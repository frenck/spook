import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { ExtensionContext } from "vscode";

import type { Away } from "../../src/connection/away.ts";
import type { ConnectionHost } from "../../src/connection/controller.ts";
import { type Home, homeURL } from "../../src/connection/home.ts";
import type { Remote } from "../../src/connection/session.ts";
import type { Unready } from "../../src/connection/status-bar.ts";
import { fakeVscode } from "../fake-vscode.ts";
import { deferred, turns as flush } from "../wait-for.ts";

const { workspace, window, commands, env } = fakeVscode({
  commands: {
    executeCommand() {},
  },
  Uri: {
    parse: String,
    joinPath: (_, name) => ({ path: name }),
  },
});

const { connectionController } =
  await import("../../src/connection/controller.ts");

const contract = {
  protocol_min: 1,
  protocol_max: 1,
  homeassistant_min: "2026.12.1",
};
const home = "https://one.example/";

function host(
  t: TestContext,
  overrides: Partial<ConnectionHost> = {},
  respond?: (m: { type: string; id: number }, socket: any) => unknown,
) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  workspace.isTrusted = true;
  workspace.workspaceFolders = [{ uri: { scheme: "file" } }];
  workspace.fs = {
    readFile: async () => new TextEncoder().encode(JSON.stringify(contract)),
  };
  const messages: string[] = [];
  window.showWarningMessage = async (m: string) => void messages.push(m);
  window.showErrorMessage = async (m: string) => void messages.push(m);
  const sockets: any[] = [];
  const tokens: string[] = [];
  // Everything the rest of the extension is told, in order.
  const shown: { remote?: Remote; away?: Away; unready?: Unready }[] = [];
  let focus!: (state: { focused: boolean }) => void;
  window.onDidChangeWindowState = (listener: typeof focus) => {
    focus = listener;
  };
  const socket = () => {
    const s: any = {
      close() {
        s.closed = true;
      },
      send(raw: string) {
        const m = JSON.parse(raw);
        const say = (data: object) =>
          queueMicrotask(() => s.onmessage?.({ data: JSON.stringify(data) }));
        if (m.type === "auth") {
          tokens.push(m.access_token);
          const r = respond?.(m, s);
          return say(
            (r as object) ?? { type: "auth_ok", ha_version: "2026.12.1" },
          );
        }
        const custom = respond?.(m, s);
        if (custom) return say({ id: m.id, ...custom });
        if (m.type === "ping") return say({ type: "pong", id: m.id });
        const result =
          m.type === "spook/editor/compatibility"
            ? {
                ...contract,
                protocol: 1,
                version: "1.2.3",
                reason: null,
                capabilities: [],
              }
            : {};
        say({ type: "result", id: m.id, success: true, result });
      },
    };
    sockets.push(s);
    setImmediate(() =>
      s.onmessage?.({ data: JSON.stringify({ type: "auth_required" }) }),
    );
    return s as WebSocket;
  };
  const context = {
    extension: { packageJSON: { version: "1.2.3" } },
    extensionUri: {},
    subscriptions: [],
    workspaceState: { get: () => "", update() {} },
  } as unknown as ExtensionContext;
  const controller = connectionController(
    context,
    {
      desktop: true,
      socket,
      pick: async () => undefined, // Escape
      signIn: async () => "token",
      refresh: async () => "token",
      ...overrides,
    },
    undefined,
    (remote, away, unready) =>
      shown.push({ remote, away, ...(unready && { unready }) }),
  );
  controller.start();
  return {
    controller,
    sockets,
    tokens,
    messages,
    shown,
    states: () => shown.map(({ away }) => away?.state),
    focus: () => focus({ focused: true }),
  };
}

test("control: Escape on a picker opened before the drop resumes the home", async (t) => {
  let escape!: () => void;
  const { controller, sockets } = host(t, {
    pick: () =>
      new Promise((r) => {
        escape = () => r(undefined);
      }),
  });
  await controller.select({ home });
  const picking = controller.select();
  sockets[0].onclose();
  escape();
  await picking;
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(sockets.length, 2);
  assert.equal(controller.session.current?.home, home);
});

test("Escape on a picker opened just after the drop must not end reconnection", async (t) => {
  const { controller, sockets } = host(t);
  await controller.select({ home });
  sockets[0].onclose(); // Home Assistant restarts
  await controller.select(); // status bar item, then Escape
  for (let i = 0; i < 120; i++) {
    t.mock.timers.tick(1000);
    await flush();
  }
  assert.equal(
    sockets.length,
    2,
    `sockets opened in two minutes after the drop: ${sockets.length - 1}`,
  );
});

test("Reconnect while Home Assistant is still starting must not end reconnection", async (t) => {
  let up = true;
  const { controller, sockets, messages } = host(t, {
    signIn: async () => {
      if (up) return "token";
      throw Object.assign(new Error(), { code: "disconnected" });
    },
  });
  await controller.select({ home });
  up = false;
  sockets[0].onclose();
  await commands["spook.reconnect"]();
  up = true;
  for (let i = 0; i < 120; i++) {
    t.mock.timers.tick(1000);
    await flush();
  }
  assert.equal(
    sockets.length,
    2,
    `sockets after the drop: ${sockets.length - 1}; message: ${messages}`,
  );
});

test("a sign-in that cannot be remembered stays connected, as the warning says", async (t) => {
  let sockets: any[] = [];
  const h = host(t, {
    async signIn(_home, _signal, stage) {
      stage({
        accept: async () => {
          throw new Error("keychain unavailable");
        },
        // desktop.ts revokes here. Home Assistant closes sockets of a revoked
        // refresh token (websocket_api/auth.py: async_register_revoke_token_callback).
        discard: () => setImmediate(() => sockets[0].onclose?.()),
      });
      return "token";
    },
    refresh: async () => undefined, // nothing was saved
  });
  sockets = h.sockets;
  await h.controller.select({ home });
  await flush();
  for (let i = 0; i < 120; i++) {
    t.mock.timers.tick(1000);
    await flush();
  }
  assert.equal(
    h.controller.session.current?.home,
    home,
    `disconnected after: ${h.messages}`,
  );
});

test("a pasted token cannot reconnect by itself, and that is no goodbye", async (t) => {
  const h = host(t, { refresh: async () => undefined }); // nothing was saved
  await h.controller.select({ home });
  h.sockets[0].onclose();
  await flush();
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(h.states().at(-1), "stopped");
  assert.equal(h.sockets.length, 1);

  // Trying again asks for a token, like the first time.
  await h.controller.tryAgain();
  assert.equal(h.controller.session.current?.home, home);
  assert.equal(h.sockets.length, 2);
});

test("a saved sign-in that is gone after a drop is a goodbye", async (t) => {
  const watch = async () => ({ dispose() {} });
  const h = host(t, {
    signIn: async () => ({ token: "token", watch }),
    refresh: async () => undefined,
  });
  await h.controller.select({ home });
  h.sockets[0].onclose();
  await flush();
  t.mock.timers.tick(1000);
  await flush();
  assert.deepEqual(h.shown.at(-1), { remote: undefined, away: undefined });
});

test("Retry Connection after the access token expired signs in with a fresh one", async (t) => {
  const start = 0; // mocked clock
  let discarded = 0;
  const h = host(
    t,
    {
      async signIn(_home, _signal, stage) {
        stage({
          accept: async () => {},
          discard: () => discarded++,
          renew: async () => "renewed",
        });
        return "token@" + (Date.now() - start);
      },
    },
    (m) => {
      if (m.type === "auth" && Date.now() - start > 1_800_000)
        return (m as any).access_token === "renewed"
          ? undefined
          : { type: "auth_invalid" };
      if (Date.now() - start > 1_800_000) return;
      if (m.type === "spook/editor/compatibility")
        return {
          type: "result",
          success: false,
          error: { code: "unknown_command" },
        };
      if (m.type === "auth/current_user")
        return { type: "result", success: true, result: { is_admin: true } };
      if (m.type === "manifest/get")
        return { type: "result", success: true, result: { domain: "spook" } };
      if (m.type === "config_entries/get")
        return {
          type: "result",
          success: true,
          result: [{ domain: "spook", state: "setup_error" }],
        };
    },
  );
  // The user repairs Spook for 31 minutes, then chooses Retry Connection.
  window.showInformationMessage = async (
    _: string,
    __: unknown,
    retry: unknown,
  ) => {
    t.mock.timers.setTime(start + 31 * 60_000);
    return retry;
  };
  await h.controller.select({ home });
  assert.equal(
    h.messages.length,
    0,
    `tokens sent: ${h.tokens}; messages: ${h.messages}; new login revoked: ${discarded}`,
  );
});

// A home without Spook, and somebody who goes to its Marketplace for it.
async function withoutSpook(
  t: TestContext,
  overrides: Partial<ConnectionHost> = {},
) {
  const state = { ready: false };
  const failure = (code: string) => ({
    type: "result",
    success: false,
    error: { code },
  });
  const h = host(t, { refresh: async () => "renewed", ...overrides }, (m) => {
    if (state.ready) return;
    if (m.type === "spook/editor/compatibility")
      return failure("unknown_command");
    if (m.type === "manifest/get") return failure("not_found");
    if (m.type === "auth/current_user")
      return { type: "result", success: true, result: { is_admin: true } };
  });
  const opened: string[] = [];
  env.openExternal = async (url: string) => {
    opened.push(url);
    return true;
  };
  window.showInformationMessage = async (_: string, action: unknown) => action;
  let cancel = () => {};
  window.withProgress = (_: unknown, run: (...args: unknown[]) => unknown) =>
    run(
      {},
      {
        onCancellationRequested: (listener: () => void) => (cancel = listener),
      },
    );
  const connecting = h.controller.select({ home });
  await flush();
  assert.equal(opened.length, 1);
  assert.ok(opened[0].startsWith(home + "marketplace/"));
  return { ...h, state, connecting, cancel: () => cancel() };
}

test("a computer notices Spook as well, with a fresh token after a restart", async (t) => {
  const h = await withoutSpook(t);
  h.sockets.at(-1).onclose();
  await flush();
  h.state.ready = true;
  // The next look finds the connection gone, and then it tries another one.
  for (const wait of [3000, 10_000]) {
    t.mock.timers.tick(wait);
    await flush();
  }
  assert.equal((await h.connecting)?.home, home);
  assert.equal(h.tokens[0], "token");
  assert.equal(h.tokens.at(-1), "renewed");
  assert.deepEqual(h.messages, []);
});

test("another home can be picked while Spook gets installed on the first", async (t) => {
  const h = await withoutSpook(t);
  const other = "https://other.example/";
  h.state.ready = true;
  const picked = h.controller.select({ home: other });
  assert.equal(await h.connecting, undefined);
  assert.equal((await picked)?.home, other);
  assert.equal(h.controller.session.current?.home, other);

  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(h.controller.session.current?.home, other);
});

const two = "https://two.example/";
const three = "https://three.example/";

for (const settled of [false, true])
  test(
    "of two choices during the wait the last one counts, " +
      (settled ? "also when the first one is on its way" : "right away"),
    async (t) => {
      let signedIn: (token: string) => void = () => {};
      const h = await withoutSpook(t, {
        signIn: async (asked) =>
          asked.home === two
            ? new Promise((resolve) => (signedIn = resolve))
            : "token",
      });
      h.state.ready = true;
      const second = h.controller.select({ home: two });
      if (settled) await flush();
      const third = h.controller.select({ home: three });
      signedIn("late");
      assert.equal((await third)?.home, three);
      assert.deepEqual(
        [await h.connecting, await second],
        [undefined, undefined],
      );
      assert.equal(h.controller.session.current?.home, three);
    },
  );

for (const [how, leave] of [
  ["disconnecting", (h) => h.controller.disconnect()],
  ["signing out of it", (h) => h.controller.disconnect(two)],
] as const satisfies [
  string,
  (h: Awaited<ReturnType<typeof withoutSpook>>) => unknown,
][])
  test(how + " right after another choice leaves no home behind", async (t) => {
    const h = await withoutSpook(t);
    h.state.ready = true;
    const connections = h.sockets.length;
    const second = h.controller.select({ home: two });
    void leave(h);
    assert.equal(await second, undefined);
    await flush();
    t.mock.timers.tick(60_000);
    await flush();
    assert.equal(h.sockets.length, connections);
    assert.equal(h.controller.session.current, undefined);
    assert.ok(h.controller.disconnected());
  });

test("connecting right after disconnecting is not lost with what was going on", async (t) => {
  const { controller } = host(t);
  const connecting = controller.select({ home });
  void controller.disconnect();
  const again = controller.select({ home });
  assert.equal((await again)?.home, home);
  assert.equal(await connecting, undefined);
});

// Spook runs by now, and the new sign-in is still being saved.
async function savingSignIn(t: TestContext) {
  const saved = deferred<void>();
  const discarded: string[] = [];
  let picked = 0;
  const h = await withoutSpook(t, {
    signIn: async ({ home }, _signal, stage) => {
      stage({
        accept: () => (home === two ? Promise.resolve() : saved.promise),
        discard: () => discarded.push(home),
        renew: async () => "renewed",
      });
      return "token";
    },
    pick: async () => void picked++,
  });
  h.sockets.at(-1).onclose();
  h.state.ready = true;
  for (const wait of [3000, 10_000]) {
    t.mock.timers.tick(wait);
    await flush();
  }
  assert.equal(h.controller.session.current?.home, home);
  return { ...h, save: () => saved.resolve(), discarded, picked: () => picked };
}

test("connecting once more cannot take back a home that is there", async (t) => {
  const h = await savingSignIn(t);
  const again = h.controller.select();
  await flush();
  h.save();
  assert.equal((await h.connecting)?.home, home);
  assert.equal((await again)?.home, home);
  assert.deepEqual(h.discarded, []);
  assert.equal(h.picked(), 0);
});

test("another home waits until the sign-in of this one is saved", async (t) => {
  const h = await savingSignIn(t);
  const second = h.controller.select({ home: two });
  await flush();
  assert.equal(h.controller.session.current?.home, home);
  h.save();
  assert.equal((await second)?.home, two);
  // Nothing goes on with the first one, like opening its folder.
  assert.equal(await h.connecting, undefined);
  assert.deepEqual(h.discarded, []);
});

test("disconnecting while another home waits its turn stops that one too", async (t) => {
  const h = await savingSignIn(t);
  const second = h.controller.select({ home: two });
  void h.controller.disconnect();
  h.save();
  assert.equal(await second, undefined);
  await flush();
  assert.equal(h.controller.session.current, undefined);
});

test("signing out of a home that waits its turn stops that one, and not the first", async (t) => {
  const h = await savingSignIn(t);
  const connections = h.sockets.length;
  const second = h.controller.select({ home: two });
  await h.controller.disconnect(two);
  h.save();
  assert.equal(await second, undefined);
  // So this one still goes on, like opening its folder.
  assert.equal((await h.connecting)?.home, home);
  await flush();
  assert.equal(h.sockets.length, connections);
  assert.equal(h.controller.session.current?.home, home);
});

test("no choice after it takes back a home that is there, however many there are", async (t) => {
  const detached = deferred<void>();
  const saved: string[] = [];
  const discarded: string[] = [];
  const { controller } = host(t, {
    signIn: async (asked, _signal, stage) => {
      stage({
        accept: async () => void saved.push(asked.home),
        discard: () => discarded.push(asked.home),
      });
      return "token";
    },
  });
  const before = await controller.select({ home: two });
  before!.detachDebuggers = new Set([() => detached.promise]);
  void controller.select({ home });
  await flush();
  assert.equal(controller.session.current?.home, home);

  const second = controller.select({ home: two });
  const third = controller.select({ home: three });
  await flush();
  assert.equal(controller.session.current?.home, home);
  detached.resolve();
  assert.equal((await third)?.home, three);
  assert.equal(await second, undefined);
  assert.deepEqual([saved, discarded], [[two, home, three], []]);
});

// A saved home that moved is still known by its first address, and another home
// can answer there now.
const saved = { home };
const typed = { home, only: homeURL(home) };
const another = "https://another.invalid/";

for (const [first, last, expected] of [
  [typed, saved, home],
  [saved, typed, another],
] as const)
  test(`an address that has another home now is another choice, and ${expected} is the last one`, async (t) => {
    const answers: ((token: string) => void)[] = [];
    const { controller } = host(t, {
      place: async (asked) =>
        asked.only ? { ...asked, home: another } : asked,
      signIn: () => new Promise((resolve) => answers.push(resolve)),
    });
    const earlier = controller.select(first);
    await flush();
    // Asking for the very same changes nothing.
    assert.equal(controller.select({ ...first }), earlier);

    const later = controller.select(last);
    await flush();
    for (const answer of answers) answer("token");
    assert.equal((await later)?.home, expected);
    assert.equal(await earlier, undefined);
  });

for (const [how, leave] of [
  ["another choice", (h) => h.controller.select({ home: two })],
  ["disconnecting", (h) => h.controller.disconnect()],
] as const satisfies [string, (h: ReturnType<typeof host>) => unknown][])
  test(`${how} does not wait for a question that is still on the screen`, async (t) => {
    const h = host(t, {
      signIn: async (asked) =>
        asked.home === home ? new Promise(() => {}) : "token",
    });
    const asking = h.controller.select({ home });
    await flush();
    void leave(h);
    assert.equal(await asking, undefined);
    await flush();
    assert.equal(h.controller.disconnected(), how === "disconnecting");
  });

test("connecting again asks for a token again when nobody answered", async (t) => {
  const answers: ((token: string) => void)[] = [];
  const { controller } = host(t, {
    signIn: (_home, _signal, _stage, _notice, offer) =>
      offer!(new Promise<string>((resolve) => answers.push(resolve))),
  });
  const unseen = controller.select({ home });
  await flush();
  const again = controller.select({ home });
  assert.equal(await unseen, undefined);
  await flush();
  assert.equal(answers.length, 2);
  answers[1]("token");
  assert.equal((await again)?.home, home);
});

test("a token for a home that does not answer can be tried again", async (t) => {
  const { controller } = host(t, {
    signIn: (_home, _signal, _stage, _notice, offer) =>
      offer!(Promise.reject(Object.assign(new Error(), { code: "timeout" }))),
  });
  const buttons: string[] = [];
  window.showErrorMessage = async (_: string, ...items: { title: string }[]) =>
    void buttons.push(...items.map(({ title }) => title));
  await controller.select({ home });
  assert.deepEqual(buttons, ["Try Again"]);
});

for (const joins of [true, false])
  test(`trying again does what ${joins ? "the one who joined" : "who asked first"} wanted after it`, async (t) => {
    const signIn = deferred<string>();
    const { controller } = host(t, { signIn: () => signIn.promise });
    window.showErrorMessage = async (_: string, again: unknown) => {
      await flush();
      return again;
    };
    const tried: Home[] = [];
    const connect = { again: (asked: Home) => tried.push(asked), quiet: true };
    void controller.select({ home }, joins ? {} : connect);
    await flush();
    const joined = controller.select({ home }, joins ? connect : {});
    signIn.reject(Object.assign(new Error(), { code: "disconnected" }));
    assert.equal(await joined, undefined);
    await flush();
    await flush();
    assert.deepEqual(tried, [{ home }]);
  });

test("the status bar stops saying that Spook is missing when it is too new", async (t) => {
  let result: object | undefined;
  const h = host(t, {}, (m) => {
    if (m.type === "auth/current_user")
      return { type: "result", success: true, result: { is_admin: true } };
    if (m.type === "manifest/get")
      return { type: "result", success: false, error: { code: "not_found" } };
    if (m.type === "spook/editor/compatibility")
      return result
        ? { type: "result", success: true, result }
        : {
            type: "result",
            success: false,
            error: { code: "unknown_command" },
          };
  });
  window.showInformationMessage = async () => undefined;
  await h.controller.select({ home });
  assert.equal(h.shown.at(-1)?.unready?.issue, "missing");

  result = {
    ...contract,
    protocol: null,
    version: "9.0.0",
    reason: "client_too_old",
    capabilities: [],
  };
  await h.controller.select({ home });
  assert.equal(h.messages.length, 1);
  assert.equal(h.shown.at(-1)?.unready, undefined);
});

test("disconnecting while the addresses are looked up asks nothing any more", async (t) => {
  const looking = deferred<Home[]>();
  const offers: string[] = [];
  const h = host(
    t,
    {
      signIn: async () => ({
        token: "token",
        watch: async () => ({ dispose() {} }),
      }),
      savedHomes: () => looking.promise,
    },
    (m) => {
      if (m.type === "spook/editor/compatibility")
        return {
          type: "result",
          success: false,
          error: { code: "unknown_command" },
        };
      if (m.type === "manifest/get")
        return { type: "result", success: false, error: { code: "not_found" } };
      if (m.type === "auth/current_user")
        return { type: "result", success: true, result: { is_admin: true } };
    },
  );
  window.showInformationMessage = async (message: string) => {
    offers.push(message);
    return new Promise(() => {});
  };
  const connecting = h.controller.select({ home });
  await flush();
  void h.controller.disconnect();
  const shown = h.shown.length;
  looking.resolve([{ home, addresses: [homeURL(home)] }]);
  assert.equal(await connecting, undefined);
  assert.deepEqual(offers, []);
  assert.equal(h.shown.length, shown);
  assert.ok(h.controller.disconnected());
});

for (const gone of [home, two])
  test(`signing out of ${gone} ${gone === home ? "ends" : "keeps"} what is said about the Spook of ${home}`, async (t) => {
    const h = await withoutSpook(t);
    // They come back from the Marketplace, and leave it at that.
    t.mock.timers.tick(1000);
    h.cancel();
    assert.equal(await h.connecting, undefined);
    assert.equal(h.shown.at(-1)?.unready?.issue, "missing");

    await h.controller.disconnect(gone);
    const { unready } = h.shown.at(-1)!;
    assert.equal(unready?.issue, gone === home ? undefined : "missing");
  });

test("a home without Spook is kept the way it was chosen", async (t) => {
  // Another saved home had this address, so the new one has a name of its own.
  const only = homeURL("https://moved.example/");
  const h = host(
    t,
    { place: async (asked) => ({ ...asked, home: "https://new.invalid/" }) },
    (m) => {
      if (m.type === "spook/editor/compatibility")
        return {
          type: "result",
          success: false,
          error: { code: "unknown_command" },
        };
      if (m.type === "manifest/get")
        return { type: "result", success: false, error: { code: "not_found" } };
      if (m.type === "auth/current_user")
        return { type: "result", success: true, result: { is_admin: true } };
    },
  );
  window.showInformationMessage = async () => undefined;
  await h.controller.select({ home: only, only });
  const { unready } = h.shown.at(-1)!;
  assert.equal(unready?.issue, "missing");
  assert.equal(unready.place.only, only);
});

test("a pasted token still works after Spook was set up", async (t) => {
  let ready = false;
  const h = host(t, { refresh: async () => undefined }, (m) => {
    if (ready) return;
    const say = (result: unknown) => ({
      type: "result",
      success: true,
      result,
    });
    if (m.type === "auth/current_user") return say({ is_admin: true });
    if (m.type === "manifest/get") return say({ domain: "spook" });
    if (m.type === "config_entries/get")
      return say([{ domain: "spook", state: "setup_error" }]);
    if (m.type === "spook/editor/compatibility")
      return {
        type: "result",
        success: false,
        error: { code: "unknown_command" },
      };
  });
  window.showInformationMessage = async (
    _: string,
    __: unknown,
    retry: unknown,
  ) => {
    ready = true;
    return retry;
  };
  await h.controller.select({ home });
  assert.equal(h.controller.session.current?.home, home);
  assert.deepEqual(h.tokens, ["token", "token"]);
  assert.deepEqual(h.messages, []);
});

for (const dropped of [true, false])
  test(
    "signing out never stops connecting to another home, connection " +
      (dropped ? "already closed" : "still open"),
    async (t) => {
      const other = "https://other.example/";
      let signedIn: (token: string) => void = () => {};
      const { controller, sockets } = host(t, {
        signIn: async (asked) =>
          asked.home === home
            ? "token"
            : new Promise((resolve) => (signedIn = resolve)),
      });
      await controller.select({ home });
      const switching = controller.select({ home: other });
      await flush();
      if (dropped) sockets[0].onclose();
      await controller.disconnect(home);
      signedIn("other");
      await switching;
      await flush();
      assert.equal(controller.session.current?.home, other);
    },
  );

test("signing out after Home Assistant closed the connection stops reconnecting", async (t) => {
  const { controller, sockets } = host(t);
  await controller.select({ home });
  sockets[0].onclose(); // The revoked session ends.
  await controller.disconnect(home);
  for (let i = 0; i < 120; i++) {
    t.mock.timers.tick(1000);
    await flush();
  }
  assert.equal(controller.session.current, undefined);
  assert.equal(sockets.length, 1);
});

test("signing out leaves an open home picker alone and lets debuggers detach", async (t) => {
  const other = "https://other.example/";
  let choose: (home: { home: string }) => void = () => {};
  const { controller } = host(t, {
    pick: () => new Promise((resolve) => (choose = resolve)),
  });
  const remote = await controller.select({ home });
  let detached = 0;
  remote!.detachDebuggers = new Set([async () => void detached++]);
  const choosing = controller.select();
  await flush();
  await controller.disconnect(home);
  assert.equal(detached, 1);
  choose({ home: other });
  await choosing;
  await flush();
  assert.equal(controller.session.current?.home, other);
});

const seconds = async (t: TestContext, count: number) => {
  for (let i = 0; i < count; i++) {
    t.mock.timers.tick(1000);
    await flush();
  }
};

// A home that can be switched off. While it is, no sign-in gets an answer.
function switchable(t: TestContext, respond?: Parameters<typeof host>[2]) {
  let up = true;
  let refused = false;
  const running = host(
    t,
    {
      refresh: async () => {
        if (refused)
          throw Object.assign(new Error("refused"), { code: "auth_invalid" });
        if (up) return "token";
        throw Object.assign(new Error(), { code: "disconnected" });
      },
    },
    respond,
  );
  return {
    ...running,
    drop() {
      up = false;
      running.sockets.at(-1).onclose();
    },
    up() {
      up = true;
    },
    refuse() {
      refused = true;
    },
  };
}

test("a home that is away for hours is found again, without a notification", async (t) => {
  const { controller, drop, up, shown, states, messages } = switchable(t);
  await controller.select({ home });
  await seconds(t, 100);
  drop();
  assert.deepEqual(states(), [undefined, "reconnecting"]);
  const { away } = shown[1];
  assert.equal(away?.home, home);
  assert.ok(away?.since !== undefined && away.since <= Date.now());

  await seconds(t, 59);
  assert.deepEqual(states(), [undefined, "reconnecting"]);
  await seconds(t, 7200);
  assert.deepEqual(states(), [undefined, "reconnecting", "unanswered"]);

  up();
  await seconds(t, 61);
  assert.equal(controller.session.current?.home, home);
  assert.equal(shown.at(-1)?.remote, controller.session.current);
  assert.deepEqual(messages, []);
});

test("the window getting the focus finds a home that is back at once", async (t) => {
  const { controller, drop, up, focus } = switchable(t);
  await controller.select({ home });
  drop();
  await seconds(t, 602);
  up();
  // Let the last try rest first.
  await seconds(t, 3);
  const connected = () => controller.session.current?.home;
  assert.equal(connected(), undefined);
  focus();
  await flush();
  assert.equal(connected(), home);
});

test("Try Again says that it is trying, and goes back to not answering", async (t) => {
  const { controller, drop, shown } = switchable(t);
  await controller.select({ home });
  drop();
  await seconds(t, 200);
  const before = shown.length;
  await commands["spook.tryAgain"]();
  assert.deepEqual(
    shown.slice(before).map(({ away }) => [away?.state, !!away?.trying]),
    [
      ["unanswered", true],
      ["unanswered", false],
    ],
  );
});

test("Try Again twice waits for one answer, and nothing keeps turning after it", async (t) => {
  const { controller, sockets } = host(t, {
    // Refuses after five seconds.
    refresh: () =>
      new Promise((_, reject) =>
        setTimeout(
          () => reject(Object.assign(new Error(), { code: "disconnected" })),
          5000,
        ),
      ),
  });
  let turning = 0;
  window.withProgress = async (_: object, work: () => Promise<unknown>) => {
    turning++;
    await work();
    turning--;
  };
  await controller.select({ home });
  sockets[0].onclose();

  let answered = 0;
  const tryAgain = () =>
    void commands["spook.tryAgain"]().then(() => answered++);
  tryAgain();
  tryAgain();
  await seconds(t, 4);
  assert.deepEqual([turning, answered], [1, 0]);
  tryAgain();
  await seconds(t, 2);
  assert.deepEqual([turning, answered], [0, 3]);
});

test("a home that drops right after every connection is not stormed", async (t) => {
  const { controller, sockets } = host(t);
  await controller.select({ home });
  let known = 0;
  for (let i = 0; i < 600; i++) {
    if (sockets.length > known && controller.session.current) {
      known = sockets.length;
      sockets.at(-1).onclose();
    }
    await seconds(t, 1);
  }
  assert.ok(sockets.length < 17, "connections: " + sockets.length);
  assert.ok(sockets.length > 10, "connections: " + sockets.length);
});

test("signing out while the home is away says goodbye and stops trying", async (t) => {
  const { controller, sockets, drop, up, shown } = switchable(t);
  await controller.select({ home });
  drop();
  await seconds(t, 5);
  await controller.disconnect(home);
  assert.deepEqual(shown.at(-1), { remote: undefined, away: undefined });

  const last = shown.length;
  up();
  await seconds(t, 200);
  assert.equal(sockets.length, 1);
  assert.equal(shown.length, last);
});

test("a sign-in that is refused after a drop is a goodbye", async (t) => {
  const { controller, sockets, drop, refuse, shown, messages } = switchable(t);
  await controller.select({ home });
  drop();
  refuse();
  await seconds(t, 5);
  assert.deepEqual(shown.at(-1), { remote: undefined, away: undefined });
  assert.equal(messages.length, 1);

  const last = shown.length;
  await seconds(t, 200);
  assert.equal(shown.length, last);
  assert.equal(sockets.length, 1);
});

test("a version that does not fit any more stops the retry, and keeps what is on screen", async (t) => {
  let old = false;
  const { controller, sockets, drop, up, states, messages } = switchable(
    t,
    (m) =>
      old && m.type === "spook/editor/compatibility"
        ? {
            type: "result",
            success: true,
            result: {
              ...contract,
              protocol: null,
              version: "1.2.3",
              reason: "client_too_old",
              capabilities: [],
            },
          }
        : undefined,
  );
  await controller.select({ home });
  drop();
  old = true;
  up();
  await seconds(t, 200);
  assert.equal(states().at(-1), "stopped");
  assert.equal(sockets.length, 2);
  assert.equal(messages.length, 1);
});

test("a home on plain HTTP asks before it connects again, so nothing is tried", async (t) => {
  const { controller, sockets, shown } = host(t);
  await controller.select({ home: "http://192.168.1.2:8123/" });
  sockets[0].onclose();
  await seconds(t, 200);
  assert.equal(sockets.length, 1);
  assert.equal(shown.at(-1)?.away?.state, "stopped");
});

test("a home that is still starting says so until it is done", async (t) => {
  let state = "RUNNING";
  let components = ["hassio"];
  const { controller, drop, up, shown } = switchable(t, (m) =>
    m.type === "get_config"
      ? { type: "result", success: true, result: { state, components } }
      : undefined,
  );
  const first = await controller.select({ home });
  assert.equal(first?.starting, false);
  assert.equal(first?.supervisor, true);
  drop();
  state = "STARTING";
  components = [];
  up();
  await seconds(t, 1);
  const remote = controller.session.current;
  assert.equal(remote?.starting, true);
  assert.equal(remote?.supervisor, false);

  await seconds(t, 30);
  assert.equal(remote?.starting, true);
  const before = shown.length;
  state = "RUNNING";
  components = ["hassio"];
  await seconds(t, 3);
  assert.equal(remote?.starting, false);
  assert.equal(remote?.supervisor, true);
  assert.deepEqual(shown.slice(before), [{ remote, away: undefined }]);
  await seconds(t, 30);
  assert.equal(shown.length, before + 1);
});
