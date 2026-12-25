import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";

import type { SecretStorage } from "vscode";

import {
  canWatch,
  plainName,
  type TemplatePin,
  templatePins,
} from "../../../src/editor/watch/storage.ts";

const home = "https://house.test/a/";
const other = "https://house.test/b/";
const one = { name: "Kitchen", template: "{{ states('light.kitchen') }}" };
const two = { template: "{{ now() }}" };

function fixture() {
  const values = new Map<string, string>();
  const secrets = {
    async get(key: string) {
      return values.get(key);
    },
    async store(key: string, value: string) {
      values.set(key, value);
    },
    async delete(key: string) {
      values.delete(key);
    },
  } as unknown as SecretStorage;
  return { values, secrets, pins: templatePins(secrets) };
}

const adds =
  (...added: TemplatePin[]) =>
  (pins: readonly TemplatePin[]) => [...pins, ...added];

const removes =
  ({ template }: TemplatePin) =>
  (pins: readonly TemplatePin[]) =>
    pins.filter((pin) => pin.template !== template);

test("each home has its own watches, and only the text, name, pause and who agreed are stored", async () => {
  const { values, pins } = fixture();
  const row = {
    ...one,
    name: " Kitchen ",
    paused: true,
    accounts: ["a1"],
    result: "private",
    home,
  };
  const stored = { ...one, paused: true, accounts: ["a1"] };
  await pins.change(home, adds(row));
  assert.deepEqual(await pins.list(home), { pins: [stored] });
  assert.deepEqual(await pins.list(other), { pins: [] });
  assert.deepEqual(await pins.list(home.slice(0, -1)), { pins: [] });

  const [[key, value]] = values;
  assert.match(key, /^spook\.templatePins:[a-f0-9]{64}$/);
  assert.doesNotMatch(value, /private|house/);
  assert.deepEqual(JSON.parse(value), [stored]);

  await pins.change(other, adds(two));
  await pins.clear(home);
  assert.deepEqual(await pins.list(other), { pins: [two] });
  assert.deepEqual(await pins.list(home), { pins: [] });
});

test("changes wait for each other, also from another store", async () => {
  const { values, secrets, pins } = fixture();
  const second = templatePins(secrets);
  await Promise.all([
    pins.change(home, adds(one)),
    second.change(home, adds(two)),
    pins.change(home, (all) => [...all].reverse()),
  ]);
  assert.deepEqual((await second.list(home)).pins, [two, one]);

  await Promise.all([
    second.change(home, removes(two)),
    pins.change(home, removes(one)),
  ]);
  assert.equal(values.size, 0);
});

test("clearing wins from a write that is still on its way", async () => {
  const { values, secrets, pins } = fixture();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { store } = secrets;
  let started!: () => void;
  const storing = new Promise<void>((resolve) => {
    started = resolve;
  });
  secrets.store = async (key, value) => {
    started();
    await pending;
    await store(key, value);
  };

  const change = pins.change(home, adds(one));
  await storing;
  const clear = templatePins(secrets).clear(home);
  release();
  await Promise.all([change, clear]);
  assert.equal(values.size, 0);
  assert.deepEqual(await pins.list(home), { pins: [] });
});

test("a list that is read late does not bring back what was cleared", async () => {
  const { values, secrets, pins } = fixture();
  await pins.change(home, adds(one));

  const { get } = secrets;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const reading = new Promise<void>((resolve) => {
    started = resolve;
  });
  secrets.get = async (key) => {
    const value = await get(key);
    started();
    await pending;
    return value;
  };

  const late = pins.list(home);
  await reading;
  // Without a queue, the clear is done long before the read is.
  const clear = pins.clear(home);
  for (let turn = 0; turn < 50; turn++) await flush();
  release();
  await Promise.all([late, clear]);
  assert.equal(values.size, 0);

  // What this window remembers is shown when the storage cannot be read.
  secrets.get = async () => assert.fail("no storage");
  assert.deepEqual(await pins.list(home), { pins: [], trouble: "read" });
});

test("a change from before a goodbye does not write", async () => {
  const { values, pins } = fixture();
  assert.equal(await pins.change(home, adds(one), () => false), undefined);
  assert.equal(values.size, 0);
});

test("a change that changes nothing does not write", async () => {
  const { secrets, pins } = fixture();
  await pins.change(home, adds(one));
  secrets.store = async () => assert.fail("unexpected write");
  assert.deepEqual(await pins.change(home, () => undefined), { pins: [one] });
});

test("only plain names, and templates that fit and have no secrets", () => {
  for (const name of [
    "",
    "   ",
    "line\nbreak",
    "name\u202e",
    "$(key)",
    "x".repeat(65),
  ])
    assert.equal(plainName(name), false, name);
  assert.ok(plainName(" " + "x".repeat(64) + " "));

  for (const template of [
    undefined,
    "",
    "not a template",
    "{{ x }} !SeCrEt key",
    "{{ x }}".padEnd(4097, " "),
  ])
    assert.equal(canWatch(template), false, template);
  assert.ok(canWatch("{{ x }}".padEnd(4096, " ")));
});

test("ten templates fit, and an eleventh is never stored", async () => {
  const { pins } = fixture();
  const ten = Array.from({ length: 10 }, (_, i) => ({
    template: "{{ " + i + " }}",
  }));
  await pins.change(home, adds(...ten));
  await assert.rejects(pins.change(home, adds(one)));
  assert.deepEqual(await pins.list(home), { pins: ten });
});

test("what cannot be read is not disclosed and never written over, and this window goes on without it", async () => {
  for (const raw of [
    "private{",
    "{}",
    JSON.stringify([one, one]),
    JSON.stringify([{ ...one, paused: "yes" }]),
    JSON.stringify([{ ...one, accounts: ["not a fingerprint"] }]),
    JSON.stringify([{ ...one, template: "{{ x }} !secret hidden" }]),
  ]) {
    const { values, secrets, pins } = fixture();
    await pins.change(home, adds(one));
    const [key] = values.keys();
    values.set(key, raw);

    const fresh = templatePins({
      get: secrets.get,
      store: secrets.store,
      delete: secrets.delete,
    } as SecretStorage);
    assert.deepEqual(await fresh.list(home), { pins: [], trouble: "read" });

    const kept = { pins: [two], trouble: "read" };
    assert.deepEqual(await fresh.change(home, adds(two)), kept);
    assert.deepEqual(await fresh.list(home), kept);
    assert.equal(values.get(key), raw);

    await fresh.clear(home);
    assert.equal(values.size, 0);
    assert.deepEqual(await fresh.list(home), { pins: [] });
  }
});

test("a read that fails once is tried again, and loses nothing it knew", async () => {
  const { secrets, pins } = fixture();
  await pins.change(home, adds(one));
  const { get } = secrets;
  secrets.get = async () => {
    throw new Error("private");
  };
  assert.deepEqual(await pins.list(home), { pins: [one], trouble: "read" });
  secrets.get = get;
  assert.deepEqual(await pins.list(home), { pins: [one] });
});

test("without a place for secrets, watches last as long as the window", async () => {
  const { values, secrets, pins } = fixture();
  secrets.store = async () => {
    throw new Error("private");
  };
  assert.deepEqual(await pins.change(home, adds(one)), {
    pins: [one],
    trouble: "store",
  });
  await pins.change(home, adds(two));
  assert.deepEqual(await pins.list(home), {
    pins: [one, two],
    trouble: "store",
  });
  assert.equal(values.size, 0);
  // One home without a place says nothing about another.
  assert.deepEqual(await pins.list(other), { pins: [] });
});
