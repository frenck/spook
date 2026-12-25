import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";

import type { ExtensionContext } from "vscode";

import { WebSessions } from "../../src/web/sessions.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent("export const commands={},window={};");
const { commands, window } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { registerWebSignOut } = await import("../../src/web/homes.ts");
hooks.deregister();

const home = "https://home.example/";
const other = "https://other.example/";
const addresses = (sessions: WebSessions) =>
  sessions.homes().map(({ home }) => home);

function fixture(
  t: TestContext,
  depart: Parameters<typeof registerWebSignOut>[3],
  duringCleanup?: () => void,
) {
  const sessions = new WebSessions();
  sessions.remember(home, { clientId: "editor", refreshToken: "private" });
  sessions.remember(other, { clientId: "editor", refreshToken: "other" });
  const events: string[] = [];
  const messages: string[] = [];
  let run!: () => Promise<void>;
  commands.registerCommand = (name: string, handler: typeof run) => {
    assert.equal(name, "spook.signOut");
    run = handler;
  };
  window.showInformationMessage = window.showWarningMessage = (
    message: string,
  ) => messages.push(message);
  window.showQuickPick = (homes: unknown[]) => homes[0];
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    events.push(
      "revoke " + new URLSearchParams(String(init.body)).get("token"),
    );
    return Response.json({});
  });
  registerWebSignOut(
    {
      subscriptions: [],
      globalState: {
        async update(key: string, value: unknown) {
          assert.equal(value, undefined);
          if (key === "spook.pinnedDocuments:" + home) {
            events.push("clear pins");
            return;
          }
          assert.equal(key, "spook.watch:" + home);
          events.push("clear entities");
        },
      },
      secrets: {
        async delete(key: string) {
          assert.match(key, /^spook\.templatePins:/);
          events.push("clear watches");
          duringCleanup?.();
        },
      },
    } as unknown as ExtensionContext,
    sessions,
    (address) => void events.push("disconnect " + address),
    async (address, action, leave) => {
      events.push(action + " " + address);
      await depart(address, action, leave);
    },
  );
  return { sessions, events, messages, run };
}

test("sign-out checks drafts before disconnecting and revoking only the selected session", async (t) => {
  const { run, events, sessions } = fixture(t, async (_, __, leave) => {
    await leave();
    events.push("guard released");
  });
  await run();
  assert.deepEqual(events.slice(0, 2), [
    "signOut " + home,
    "disconnect " + home,
  ]);
  assert.deepEqual(events.slice(2, -1).sort(), [
    "clear entities",
    "clear pins",
    "clear watches",
    "revoke private",
  ]);
  assert.equal(events.at(-1), "guard released");
  assert.deepEqual(addresses(sessions), [other]);
});

test("sign-out preserves a replacement session created during watch cleanup", async (t) => {
  let replacement: AbortSignal | undefined;
  const { run, events, sessions } = fixture(
    t,
    async (_, __, leave) => leave(),
    () => {
      sessions.remember(home, { clientId: "editor", refreshToken: "new" });
      replacement = sessions.signal(home);
    },
  );
  const original = sessions.signal(home);
  await run();
  assert.deepEqual(events.slice(0, 2), [
    "signOut " + home,
    "disconnect " + home,
  ]);
  assert.ok(original?.aborted);
  assert.ok(replacement && !replacement.aborted);
  assert.equal(sessions.signal(home), replacement);
  assert.deepEqual(
    events.filter((event) => event.startsWith("revoke ")),
    ["revoke private"],
  );
  assert.ok(events.includes("clear pins"));
});

test("cancelled selection, refused departure and failed draft checks leave sign-ins alone", async (t) => {
  let failed = false;
  const { run, events, sessions, messages } = fixture(t, async () => {
    if (failed) throw Error("private");
  });
  const original = sessions.signal(home);
  window.showQuickPick = () => undefined;
  await run();
  assert.deepEqual(events, []);
  window.showQuickPick = () => ({ home });
  await run();
  assert.deepEqual(messages, []);
  failed = true;
  await run();
  assert.deepEqual(events, ["signOut " + home, "signOut " + home]);
  assert.deepEqual(addresses(sessions), [home, other]);
  assert.equal(sessions.signal(home), original);
  assert.equal(original?.aborted, false);
  assert.deepEqual(messages, [
    "Could not check local drafts. Sign-out cancelled.",
  ]);
});

test("a replacement session at the same address invalidates both picker and draft confirmations", async (t) => {
  const { run, events, sessions, messages } = fixture(
    t,
    async (_, __, leave) => {
      replace();
      await leave();
    },
  );
  // Keeping the token isolates the session change from automatic token retirement.
  function replace() {
    sessions.remember(home, { clientId: "editor", refreshToken: "private" });
  }
  window.showQuickPick = () => {
    replace();
    return { home };
  };
  await run();
  assert.deepEqual(events, []);
  window.showQuickPick = () => ({ home });
  await run();
  assert.deepEqual(events, ["signOut " + home]);
  assert.deepEqual(addresses(sessions), [home, other]);
  assert.deepEqual(messages, []);
});
