import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import type { ExtensionContext, StatusBarItem } from "vscode";
import type { ConnectionHost } from "../../src/connection/controller.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = { registerCommand(name, fn) { commands[name] = fn; }, executeCommand() {} };
  export const env = {}, window = {}, workspace = {};
  export const FileType = { File: 1 };
  export const Uri = { parse: value => value, joinPath: (uri, name) => ({ path: name }) };
`);
const { workspace, window, commands } = await import(api);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { shortCircuit: true, url: api } : next(name, context),
});
const { connectionController } =
  await import("../../src/connection/controller.ts");
hooks.deregister();

const contract = {
  protocol_min: 1,
  protocol_max: 1,
  homeassistant_min: "2026.12.1",
};
const home = "https://one.example/";
const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
};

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
        if (custom) return say({ id: m.id, ...(custom as object) });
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
    { show() {} } as StatusBarItem,
    () => {},
  );
  controller.start();
  return { controller, sockets, tokens, messages };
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
    async signIn(_a, _n, _s, stage) {
      stage!({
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

test("Retry Connection after the access token expired signs in with a fresh one", async (t) => {
  const start = 0; // mocked clock
  let discarded = 0;
  const h = host(
    t,
    {
      async signIn(_a, _n, _s, stage) {
        stage!({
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

for (const dropped of [true, false])
  test(
    "signing out never stops connecting to another home, connection " +
      (dropped ? "already closed" : "still open"),
    async (t) => {
      const other = "https://other.example/";
      let signedIn: (token: string) => void = () => {};
      const { controller, sockets } = host(t, {
        signIn: async (address) =>
          address === home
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
