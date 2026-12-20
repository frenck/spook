import assert from "node:assert/strict";
import test from "node:test";
import type { SecretStorage } from "vscode";
import { templatePins } from "../../../src/editor/watch/storage.ts";

const home = "https://house.test/a/";
const other = "https://house.test/b/";
const one = { name: "Kitchen", template: "{{ states('light.kitchen') }}" };
const two = { name: "Time", template: "{{ now() }}" };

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

test("scope secrets by exact home and store only explicit names and expressions", async () => {
  const { values, pins } = fixture();
  const row = { ...one, name: " Kitchen ", result: "private", home };
  await pins.save(home, row);
  assert.deepEqual(await pins.list(home), [one]);
  assert.deepEqual(await pins.list(other), []);
  assert.deepEqual(await pins.list(home.slice(0, -1)), []);
  const [key] = values.keys();
  assert.match(key, /^spook\.templatePins:[a-f0-9]{64}$/);
  assert.equal(values.get(key), JSON.stringify([one]));
  await pins.save(other, two);
  await pins.clear(home);
  assert.deepEqual(await pins.list(other), [two]);
  assert.deepEqual(await pins.list(home), []);
});

test("serialize writes across stores and preserve a renamed watch on stale removal", async () => {
  const { values, secrets, pins } = fixture();
  const second = templatePins(secrets);
  const renamed = { ...one, name: "Lamp" };
  await Promise.all([
    pins.save(home, one),
    second.save(home, two),
    pins.save(home, renamed, one.name),
    second.remove(home, one),
  ]);
  assert.deepEqual(await second.list(home), [renamed, two]);
  await Promise.all([second.remove(home, two), pins.remove(home, renamed)]);
  assert.equal(values.size, 0);
  const save = pins.save(home, one);
  const clear = second.clear(home);
  assert.deepEqual(await pins.list(home), []);
  await Promise.all([save, clear]);
});

test("move saved templates by text in the displayed order and keep current names", async () => {
  const { pins, secrets } = fixture();
  const second = templatePins(secrets);
  const renamed = { ...one, name: "Lamp" };
  const order = [one.template, two.template];
  await pins.save(home, one);
  await pins.save(home, two);
  await pins.save(other, one);
  const rename = second.save(home, renamed, one.name);
  const move = pins.move(home, one.template, 1, order);
  const stale = second.move(home, one.template, -1, order);
  order.reverse();
  await rename;
  assert.equal(await move, true);
  assert.equal(await stale, false);
  assert.deepEqual(await pins.list(home), [two, renamed]);
  assert.equal(await pins.move(home, one.template, -1, order), true);
  assert.deepEqual(await pins.list(home), [renamed, two]);
  assert.deepEqual(await pins.list(other), [one]);
});

test("boundary and stale moves do not write or restore deleted watches", async () => {
  const { pins, secrets } = fixture();
  await pins.save(home, one);
  await pins.save(home, two);
  secrets.store = async () => assert.fail("unexpected write");
  const order = [one.template, two.template];
  assert.equal(await pins.move(home, one.template, -1, order), false);
  assert.equal(await pins.move(home, two.template, 1, order), false);
  assert.equal(await pins.move(home, "{{ missing }}", 1, order), false);
  assert.equal(await pins.move(home, one.template, 1, [one.template]), false);
  const clear = templatePins(secrets).clear(home);
  assert.equal(await pins.move(home, one.template, 1, order), false);
  await clear;
  assert.deepEqual(await pins.list(home), []);
});

test("reject unsafe names, secret tags, invalid expressions and oversized inputs", async () => {
  const { values, pins } = fixture();
  for (const name of [
    "",
    "   ",
    "line\nbreak",
    "name\u202e",
    "$(key)",
    "x".repeat(65),
  ])
    await assert.rejects(pins.save(home, { ...one, name }));
  for (const template of [
    "",
    "not a template",
    "{{ x }} !SeCrEt key",
    "{{ x }}".padEnd(4097, " "),
  ])
    await assert.rejects(pins.save(home, { ...one, template }));
  assert.equal(values.size, 0);
  const exact = { name: "x".repeat(64), template: "{{ x }}".padEnd(4096, " ") };
  await pins.save(home, exact);
  assert.deepEqual(await pins.list(home), [exact]);
});

test("ten unique expressions fit, and existing pins remain editable at capacity", async () => {
  const { pins } = fixture();
  const entries = Array.from({ length: 10 }, (_, i) => ({
    name: String(i),
    template: "{{ " + i + " }}",
  }));
  await Promise.all(entries.map((pin) => pins.save(home, pin)));
  await assert.rejects(pins.save(home, one), /10/);
  await pins.save(home, { ...entries[0], name: "Zero" }, entries[0].name);
  const list = await pins.list(home);
  assert.equal(list.length, 10);
  assert.equal(list[0].name, "Zero");
});

test("corrupt secrets are neither disclosed nor overwritten, but clear still works", async () => {
  const { values, pins } = fixture();
  await pins.save(home, one);
  const [key] = values.keys();
  for (const raw of [
    "private{",
    "{}",
    JSON.stringify([one, one]),
    JSON.stringify([{ ...one, template: "{{ x }} !secret hidden" }]),
  ]) {
    values.set(key, raw);
    await assert.rejects(
      pins.list(home),
      /The saved template watches could not be read\.$/,
    );
    await assert.rejects(pins.save(home, two));
    await assert.rejects(pins.move(home, one.template, 1, [one.template]));
    assert.equal(values.get(key), raw);
  }
  await pins.clear(home);
  assert.equal(values.size, 0);
});

test("a failed write does not block a later one", async () => {
  const { secrets, pins } = fixture();
  const store = secrets.store;
  secrets.store = async () => {
    throw new Error("storage unavailable");
  };
  await assert.rejects(pins.save(home, one), /storage unavailable/);
  secrets.store = store;
  await pins.save(home, two);
  assert.deepEqual(await pins.list(home), [two]);
});
