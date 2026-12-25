import assert from "node:assert/strict";
import test from "node:test";

import type { Memento } from "vscode";

import { accountGuard } from "../../src/connection/account.ts";
import type { Remote } from "../../src/connection/session.ts";

const home = "https://house.example/";
const first = "a".repeat(32);
const other = "0123456789abcdef".repeat(2);

function fixture(during?: (step: "confirm" | "write") => void) {
  const values = new Map<string, unknown>();
  const writes: unknown[] = [];
  const prompts: { address: string; name: string; legacy: boolean }[] = [];
  const state = {
    get(key: string, fallback?: unknown) {
      return values.get(key) ?? fallback;
    },
    async update(key: string, value: unknown) {
      writes.push([key, value]);
      values.set(key, value);
      during?.("write");
    },
  } as Pick<Memento, "get" | "update">;
  const signedIn: string[][] = [];
  const settings = {
    drafts: false,
    active: false,
    accept: false,
    current: true,
  };
  let former: string[] = [];
  const guard = () =>
    accountGuard(state, {
      hasDrafts: async () => settings.drafts,
      active: () => settings.active,
      async confirm(address, name, legacy) {
        prompts.push({ address, name, legacy });
        during?.("confirm");
        return settings.accept;
      },
      signedIn: (address, account) => void signedIn.push([address, account]),
      former: () => former,
    });
  function check(
    id: string,
    address = home,
    admin = true,
    before: string[] = [],
  ) {
    former = before;
    const remote = {
      home: address,
      name: "House",
      client: {
        async request(type: string) {
          assert.equal(type, "auth/current_user");
          return { id, is_admin: admin, name: "Test Owner" };
        },
      },
    } as unknown as Remote;
    // Reconstruct the guard to exercise persisted bindings after reload.
    return guard()(remote, () => settings.current);
  }
  return { check, settings, writes, prompts, signedIn, values };
}

test("bind a new workspace without prompting and recognize the same account after reload", async () => {
  const { check, settings, writes, prompts } = fixture();
  await check(first);
  assert.ok(writes.length);
  assert.ok(!JSON.stringify(writes).includes(first));
  assert.ok(!JSON.stringify(writes).includes(home));
  assert.ok(!JSON.stringify(writes).includes("Test Owner"));
  settings.drafts = true;
  settings.active = true;
  await check(first);
  settings.drafts = false;
  settings.active = false;
  await check(other, "https://other.example/");
  await check(first);
  assert.deepEqual(prompts, []);
});

test("legacy drafts require explicit approval before binding the first account", async () => {
  const { check, settings, writes, prompts } = fixture();
  settings.drafts = true;
  await assert.rejects(check(first), { code: "account_cancelled" });
  assert.equal(writes.length, 0);
  assert.equal(prompts[0].name, "Test Owner");
  settings.accept = true;
  await check(first);
  await check(first);
  assert.deepEqual(
    prompts.map((p) => [p.address, p.legacy]),
    [
      [home, true],
      [home, true],
    ],
  );
});

test("an active session or retained drafts prevent replacing a binding", async () => {
  const { check, settings, prompts } = fixture();
  await check(first);
  settings.accept = true;
  settings.active = true;
  await assert.rejects(check(other), { code: "account_changed" });
  settings.active = false;
  settings.drafts = true;
  await assert.rejects(check(other), { code: "account_changed" });
  await check(first);
  assert.deepEqual(prompts, []);
});

test("only explicit approval can change accounts after disconnecting without drafts", async () => {
  const { check, settings, prompts } = fixture();
  await check(first);
  await assert.rejects(check(other), { code: "account_cancelled" });
  await check(first);
  settings.accept = true;
  await check(other);
  settings.active = true;
  await check(other);
  await assert.rejects(check(first), { code: "account_changed" });
  assert.deepEqual(
    prompts.map((p) => [p.address, p.legacy]),
    [
      [home, false],
      [home, false],
    ],
  );
});

test("a stale identity response cannot bind the workspace", async () => {
  const { check, settings, writes, prompts } = fixture();
  const pending = check(first);
  settings.current = false;
  await pending;
  assert.deepEqual(writes, []);
  settings.current = true;
  await check(other);
  assert.deepEqual(prompts, []);
});

test("only verified administrator identities can bind the workspace", async () => {
  const { check, writes, prompts } = fixture();
  for (const id of [
    "",
    first.slice(1),
    first.toUpperCase(),
    "g".repeat(32),
    first + "0",
  ])
    await assert.rejects(check(id), { code: "invalid_response" });
  await assert.rejects(check(first, home, false), { code: "unauthorized" });
  assert.deepEqual(writes, []);
  assert.deepEqual(prompts, []);
});

test("late approval or persistence cannot replace the previous account after cancellation", async () => {
  for (const phase of ["confirm", "write"]) {
    const h = fixture((step) => {
      if (step === phase && h.settings.accept) h.settings.current = false;
    });
    await h.check(first);
    h.settings.accept = true;
    await h.check(other);
    assert.ok(!h.settings.current);
    h.settings.current = true;
    h.settings.active = true;
    await h.check(first);
    await assert.rejects(h.check(other), { code: "account_changed" });
  }
});

test("a draft created while confirming an account change blocks the switch", async () => {
  const h = fixture((step) => {
    if (step === "confirm") h.settings.drafts = true;
  });
  await h.check(first);
  h.settings.accept = true;
  await assert.rejects(h.check(other), { code: "account_changed" });
  await h.check(first);
});

test("the history hears who signed in, also when the workspace keeps another account", async () => {
  const { check, settings, signedIn } = fixture();
  await check(first);
  await assert.rejects(check(other), { code: "account_cancelled" });
  assert.deepEqual(
    signedIn.map(([address]) => address),
    [home, home],
  );
  const [[, before], [, after]] = signedIn;
  assert.notEqual(before, after);
  assert.ok(!before.includes(first));

  // A reply that comes too late says nothing about this connection.
  settings.current = false;
  await check(first);
  settings.current = true;
  await assert.rejects(check(first, home, false), { code: "unauthorized" });
  assert.equal(signedIn.length, 2);
});

test("a workspace that knew the home by its old key keeps its account", async () => {
  const old = "http://homeassistant.local:8123/";
  const { check, settings, prompts, values } = fixture();
  await check(first, old);
  settings.drafts = true;

  // The same person, and then somebody else who has to be asked for.
  await check(first, home, true, [old]);
  assert.deepEqual(prompts, []);
  for (const key of [...values.keys()].slice(1)) values.delete(key);
  await assert.rejects(check(other, home, true, [old]), {
    code: "account_cancelled",
  });
  assert.equal(prompts.length, 1);
});
