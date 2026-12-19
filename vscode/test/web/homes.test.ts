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

function fixture(
  t: TestContext,
  depart: Parameters<typeof registerWebSignOut>[3],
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
  window.showQuickPick = (homes: string[]) => homes[0];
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
          assert.equal(key, "spook.watch:" + home);
          assert.equal(value, undefined);
          events.push("clear entities");
        },
      },
      secrets: {
        async delete(key: string) {
          assert.match(key, /^spook\.templatePins:/);
          events.push("clear watches");
        },
      },
    } as unknown as ExtensionContext,
    sessions,
    (address) => events.push("disconnect " + address),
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
  assert.deepEqual(events.slice(2, 4).sort(), [
    "clear entities",
    "clear watches",
  ]);
  assert.deepEqual(
    [...events.slice(0, 2), ...events.slice(4)],
    [
      "signOut " + home,
      "disconnect " + home,
      "revoke private",
      "guard released",
    ],
  );
  assert.deepEqual(sessions.homes(), [other]);
});

test("cancelled selection, refused departure and failed draft checks leave sign-ins alone", async (t) => {
  let failed = false;
  const { run, events, sessions, messages } = fixture(t, async () => {
    if (failed) throw Error("private");
  });
  window.showQuickPick = () => undefined;
  await run();
  assert.deepEqual(events, []);
  window.showQuickPick = () => home;
  await run();
  assert.deepEqual(messages, []);
  failed = true;
  await run();
  assert.deepEqual(events, ["signOut " + home, "signOut " + home]);
  assert.deepEqual(sessions.homes(), [home, other]);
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
    return home;
  };
  await run();
  assert.deepEqual(events, []);
  window.showQuickPick = () => home;
  await run();
  assert.deepEqual(events, ["signOut " + home]);
  assert.deepEqual(sessions.homes(), [home, other]);
  assert.deepEqual(messages, []);
});
