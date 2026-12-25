import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { registerHooks } from "node:module";
import test, { mock, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import type { ExtensionContext } from "vscode";

import type { ConnectionHost } from "../../src/connection/controller.ts";
import { endpoint, studioHome } from "../../src/connection/home.ts";
import { mcpAddress } from "../../src/connection/mcp/endpoint.ts";
import { mcpReady } from "../../src/desktop/session-watch.ts";
import { studioConnection, studioHost } from "../../src/desktop/studio.ts";

const app = { HASS_SERVER: "http://supervisor/core", HASS_TOKEN: "app-only" };
const contract = {
  protocol_min: 1,
  protocol_max: 1,
  homeassistant_min: "2026.12.1",
};

test("a missing app credential does not enable desktop OAuth", () => {
  assert.ok(studioHost({ HASS_SERVER: app.HASS_SERVER }));
  assert.ok(!studioHost({ HASS_SERVER: "http://supervisor.example/core" }));
  assert.ok(!studioHost({}));
});

test("only recognize the app's exact Core proxy and a nonempty matching credential", () => {
  const ready = () => true;
  for (const HASS_SERVER of [
    undefined,
    "http://supervisor",
    "http://supervisor/core?test",
    "http://supervisor.example/core",
    "https://supervisor/core",
    "http://user@supervisor/core",
  ])
    assert.equal(studioConnection({ ...app, HASS_SERVER }, ready), undefined);
  for (const HASS_TOKEN of [undefined, "", "  "])
    assert.equal(studioConnection({ ...app, HASS_TOKEN }, ready), undefined);
  assert.equal(
    studioConnection({ ...app, SUPERVISOR_TOKEN: "different" }, ready),
    undefined,
  );
  assert.ok(
    studioConnection(
      {
        ...app,
        HASS_SERVER: app.HASS_SERVER + "/",
        SUPERVISOR_TOKEN: app.HASS_TOKEN,
      },
      ready,
    ),
  );
  assert.throws(() => endpoint(studioHome));
  assert.deepEqual(mcpAddress(studioHome, "2026.12.1"), {
    skipped: "synthetic",
  });
});

// Exercise the real activation, reconnect and protocol code without loading editor views.
const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const version="1.130.0";
  export const extensions={getExtension:()=>undefined};
 export const QuickPickItemKind={Separator:-1},commands={},workspace={getConfiguration:()=>({get:(_key,fallback)=>fallback}),onDidChangeConfiguration:()=>({dispose(){}})},window={tabGroups:{all:[]},onDidChangeWindowState(){},createOutputChannel:()=>({info(){},warn(){},dispose(){}})},env={},Uri={joinPath:()=>"",parse:value=>value};
 export const FileType={File:1},ProgressLocation={},FileSystemError={},StatusBarAlignment={Left:1},UIKind={Desktop:1,Web:2};
 export class TabInputWebview {}
 export const registerMcp=()=>({update(){}}),newCommand=()=>{};
 export const registerDocuments=()=>({async hasDrafts(){return false},updateLiveHome(remote){window.current=remote}});
`);
const { commands, workspace, window, env } = await import(api);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return [
      "vscode",
      "./connection/mcp/provider.ts",
      "./editor/documents.ts",
      "../drafts/create-editor.ts",
    ].includes(name)
      ? { shortCircuit: true, url: api }
      : next(name, ctx);
  },
});
const { register } = await import("../../src/extension.ts");
hooks.deregister();

function host(
  t: TestContext,
  trusted: boolean,
  remembered?: string,
  desktop = true,
  overrides: Partial<ConnectionHost> = {},
) {
  const sockets: Socket[] = [];
  class Socket {
    url: string;
    sent: Record<string, unknown>[] = [];
    closed = false;
    onmessage?: (message: { data: string }) => void;
    onclose?: () => void;
    constructor(url: string) {
      this.url = url;
      sockets.push(this);
      this.receive({ type: "auth_required" });
    }
    receive(frame: unknown) {
      queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(frame) }));
    }
    send(data: string) {
      const frame = JSON.parse(data);
      this.sent.push(frame);
      if (frame.type === "auth")
        this.receive({
          type: "auth_ok",
          ha_version: contract.homeassistant_min,
        });
      else
        this.receive({
          type: "result",
          id: frame.id,
          success: true,
          result:
            frame.type === "auth/current_user"
              ? { id: "a".repeat(32), is_admin: true }
              : frame.type === "get_config"
                ? { location_name: "Kitchen" }
                : {
                    ...contract,
                    version: "1.2.3",
                    protocol: 1,
                    capabilities: [],
                    reason: null,
                  },
        });
    }
    close() {
      this.closed = true;
    }
  }
  const original = globalThis.WebSocket;
  globalThis.WebSocket = Socket as unknown as typeof WebSocket;
  t.after(() => {
    globalThis.WebSocket = original;
  });
  workspace.isTrusted = trusted;
  workspace.workspaceFolders = [{ uri: { scheme: "file" } }];
  workspace.fs = {
    stat: async () => ({ type: 1 }),
    readFile: async () => new TextEncoder().encode(JSON.stringify(contract)),
  };
  workspace.onDidGrantWorkspaceTrust = (fn: () => void) => {
    workspace.grant = fn;
  };
  workspace.getConfiguration = () => ({
    get: () => "https://browser.example/",
  });
  window.current = undefined;
  window.createStatusBarItem = () => ({ show() {} });
  const errors: string[] = [];
  window.showErrorMessage = (message: string) => errors.push(message);
  const external: string[] = [];
  env.openExternal = (address: string) => {
    external.push(address);
    return true;
  };
  commands.registerCommand = (name: string, run: () => void) => {
    commands[name] = run;
  };
  commands.executeCommand = () => {};
  const state = new Map<string, string>();
  const context = {
    subscriptions: [],
    globalState: { get: () => undefined },
    workspaceState: {
      get: (key: string, fallback?: string) =>
        (key === "spook.connectedHome" ? remembered : state.get(key)) ??
        fallback,
      update: (key: string, value: string) => {
        if (key === "spook.connectedHome") remembered = value;
        else state.set(key, value);
      },
    },
    extension: { packageJSON: { version: "1.2.3" } },
  } as unknown as ExtensionContext;
  let choice: string = studioHome;
  const oauth: string[] = [];
  const studio = studioConnection(app, () => workspace.isTrusted)!;
  const { disconnect } = register(context, {
    desktop,
    async signIn({ home }) {
      oauth.push(home);
      return "interactive";
    },
    pick: async () => ({ home: choice }),
    async refresh(home) {
      oauth.push(home);
      return "refreshed";
    },
    studio: desktop ? studio : undefined,
    ...overrides,
  });
  t.after(() => disconnect());
  return {
    sockets,
    oauth,
    external,
    errors,
    studio,
    remembered: () => remembered,
    disconnect,
    connect(home: string) {
      choice = home;
      return commands["spook.connect"]();
    },
    grant() {
      workspace.isTrusted = true;
      workspace.grant();
    },
  };
}

// Node makes the fingerprint of an account on another thread, and on a busy
// machine that takes longer than `settle` waits. Many of these tests see that
// Spook does not connect, so there is nothing to wait for either.
mock.method(
  crypto.subtle,
  "digest",
  async (_: string, data: Uint8Array) =>
    Uint8Array.from(hash("sha256", data, "buffer")).buffer,
);

async function settle() {
  for (let i = 0; i < 50 && !window.current; i++) await delay(1);
  await new Promise<void>((resolve) => setImmediate(resolve));
}

test("trust gates both interactive and automatic app connections and is checked on every socket", async (t) => {
  const h = host(t, false);
  await h.connect(studioHome);
  assert.equal(h.errors.length, 1);
  assert.throws(
    () => h.studio({ version: "1.2.3", contract, closed() {} }),
    /trust/i,
  );
  assert.equal(h.sockets.length, 0);
  h.grant();
  await settle();
  assert.equal(window.current.home, studioHome);
  assert.equal(window.current.name, "Kitchen");
  assert.deepEqual(h.oauth, []);
});

test("app reconnects stay on the Core proxy and browser navigation never sees its credential", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = host(t, true);
  await settle();
  await commands["spook.openHome"]();
  assert.deepEqual(h.external, ["https://browser.example/"]);
  h.sockets[0].onclose!();
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(h.sockets.length, 2);
  for (const socket of h.sockets) {
    assert.equal(socket.url, "ws://supervisor/core/websocket");
    assert.deepEqual(socket.sent[0], {
      type: "auth",
      access_token: app.HASS_TOKEN,
    });
    assert.deepEqual(
      socket.sent.map((m) => m.type),
      ["auth", "spook/editor/compatibility", "get_config", "auth/current_user"],
    );
    assert.ok(!JSON.stringify(socket.sent.slice(1)).includes(app.HASS_TOKEN));
  }
  assert.deepEqual(h.oauth, []);
  commands["spook.disconnect"]();
  assert.equal(h.remembered(), "");
  assert.ok(h.sockets[1].closed);
  t.mock.timers.tick(30000);
  await settle();
  assert.equal(h.sockets.length, 2);
});

test("a remembered OAuth home takes precedence and switching back never forwards the app token", async (t) => {
  const home = "https://other.example/ha/";
  const h = host(t, true, home);
  await settle();
  await h.connect(studioHome);
  assert.equal(h.remembered(), studioHome);
  await h.connect(home);
  assert.equal(h.remembered(), home);
  assert.deepEqual(h.oauth, [home, home]);
  assert.deepEqual(
    h.sockets.map((s) => [s.url, s.sent[0].access_token]),
    [
      ["wss://other.example/ha/api/websocket", "refreshed"],
      ["ws://supervisor/core/websocket", app.HASS_TOKEN],
      ["wss://other.example/ha/api/websocket", "interactive"],
    ],
  );
});

test("an explicit disconnect survives activation and a later trust grant", async (t) => {
  const h = host(t, false, "");
  h.grant();
  await settle();
  assert.equal(h.sockets.length, 0);
  assert.deepEqual(h.oauth, []);
});

test("reconnect rechecks workspace trust before opening another app socket", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = host(t, true, studioHome);
  await settle();
  h.sockets[0].onclose!();
  workspace.isTrusted = false;
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(h.sockets.length, 1);
  assert.equal(window.current, undefined);
  assert.deepEqual(h.oauth, []);
});

test("granting trust resumes a remembered Studio Code Server home", async (t) => {
  const h = host(t, false, studioHome);
  await settle();
  assert.equal(h.sockets.length, 0);
  h.grant();
  await settle();
  assert.equal(h.sockets.length, 1);
  assert.equal(window.current.home, studioHome);
});

test("web reconnects in memory without reading or replacing a desktop workspace home", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = host(t, true, studioHome, false);
  await settle();
  assert.equal(h.sockets.length, 0);
  const home = "https://browser.example/ha/";
  await h.connect(home);
  h.sockets[0].onclose!();
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(window.current.home, home);
  assert.deepEqual(h.oauth, [home, home]);
  assert.equal(h.sockets[1].sent[0].access_token, "refreshed");
  h.sockets[1].onclose!();
  void h.disconnect(home);
  t.mock.timers.tick(30000);
  await settle();
  assert.equal(h.sockets.length, 2);
  assert.equal(h.remembered(), studioHome);
});

test("reconnect sticks to the active or dropped home after a cancelled switch", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const home = "https://one.example/sub/";
  const h = host(t, false);
  await h.connect(home);
  await h.connect(studioHome);
  await commands["spook.reconnect"]();
  assert.equal(window.current.home, home);
  assert.ok(h.sockets[0].closed);
  h.sockets[1].onclose!();
  await commands["spook.reconnect"]();
  t.mock.timers.tick(30000);
  await settle();
  assert.deepEqual(h.oauth, [home, home, home]);
  assert.equal(h.sockets.length, 3);
  assert.equal(window.current.home, home);
});

test("disconnect cancels sign-in and prevents a late token opening a socket", async (t) => {
  let signal: AbortSignal | undefined;
  const h = host(t, true, "", true, {
    async signIn(_home, abort) {
      signal = abort;
      await settle();
      return "late";
    },
  });
  const pending = h.connect("https://one.example/");
  await Promise.resolve();
  void h.disconnect("https://one.example/");
  await pending;
  assert.ok(signal?.aborted);
  assert.equal(h.sockets.length, 0);
  assert.deepEqual(h.errors, []);
});

test("a failed sign-in never exposes error text, and only asks the chosen address", async (t) => {
  const probes: string[] = [];
  const h = host(t, true, "", true, {
    async signIn() {
      throw Object.assign(new Error("private"), { code: "disconnected" });
    },
    async probe(address) {
      probes.push(address);
      return "refused";
    },
  });
  await h.connect("https://one.example/");
  assert.deepEqual(probes, ["https://one.example/", "https://one.example/"]);
  assert.equal(h.errors.length, 1);
  assert.doesNotMatch(h.errors[0], /private/);
});

test("a failed WebSocket connection asks only the chosen address what is wrong", async (t) => {
  const home = "https://one.example/ha/";
  const probes: string[] = [];
  const h = host(t, true, "", true, {
    async probe(address) {
      probes.push(address);
      return "refused";
    },
  });
  globalThis.WebSocket = class {
    constructor() {
      throw Object.assign(new Error("private"), { code: "disconnected" });
    }
  } as unknown as typeof WebSocket;
  await h.connect(home);
  assert.deepEqual(h.oauth, [home]);
  assert.deepEqual(probes, [home, home]);
  assert.match(h.errors[0], /WebSocket upgrade/);
  assert.doesNotMatch(h.errors[0], /private/);
});

for (const bundled of [false, true]) {
  test(`trust grant refreshes the remembered OAuth home ${bundled ? "inside" : "outside"} Studio Code Server`, async (t) => {
    const home = "https://remembered.example/sub/";
    const h = host(t, false, home, true, bundled ? {} : { studio: undefined });
    await settle();
    assert.deepEqual(h.oauth, []);
    assert.equal(h.sockets.length, 0);
    h.grant();
    await settle();
    assert.deepEqual(h.oauth, [home]);
    assert.equal(h.sockets.length, 1);
    assert.equal(
      h.sockets[0].url,
      "wss://remembered.example/sub/api/websocket",
    );
    assert.deepEqual(h.sockets[0].sent[0], {
      type: "auth",
      access_token: "refreshed",
    });
    assert.equal(window.current.home, home);
  });
}

test("a missing saved credential after trust never opens interactive sign-in", async (t) => {
  const home = "https://remembered.example/";
  const refresh = t.mock.fn(async () => undefined);
  const h = host(t, false, home, true, { refresh, studio: undefined });
  await settle();
  assert.equal(refresh.mock.callCount(), 0);
  h.grant();
  await settle();
  assert.equal(refresh.mock.callCount(), 1);
  assert.deepEqual(h.oauth, []);
  assert.equal(h.sockets.length, 0);
});

test("granting trust cannot supersede a manual selection or disconnect", async (t) => {
  const home = "https://chosen.example/";
  const h = host(t, false, "https://remembered.example/");
  await h.connect(home);
  assert.equal(window.current.home, home);
  commands["spook.disconnect"]();
  h.grant();
  await settle();
  assert.equal(window.current, undefined);
  assert.deepEqual(h.oauth, [home]);
  assert.equal(h.sockets.length, 1);
});

test("trust granted during a manual selection leaves that home in control", async (t) => {
  const home = "https://chosen.example/";
  const h = host(t, false, "https://remembered.example/");
  const connecting = h.connect(home);
  h.grant();
  await connecting;
  await settle();
  assert.equal(window.current.home, home);
  assert.deepEqual(h.oauth, [home]);
  assert.equal(h.sockets.length, 1);
});

test("a dropped manual connection cannot refresh credentials before trust", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const home = "https://chosen.example/";
  const h = host(t, false, "https://remembered.example/");
  await h.connect(home);
  h.sockets[0].onclose!();
  t.mock.timers.tick(1000);
  await settle();
  assert.deepEqual(h.oauth, [home]);
  h.grant();
  await settle();
  assert.equal(h.sockets.length, 1);
  assert.deepEqual(h.oauth, [home]);
});

test(
  "a slow and then failed desktop sign-in save leaves editing connected without MCP access",
  { timeout: 5000 },
  async (t) => {
    let fail!: () => void;
    const saving = new Promise<void>((_, reject) => {
      fail = () => reject(new Error("keychain unavailable"));
    });
    const h = host(t, true, "", true, {
      async signIn(_home, _signal, stage) {
        stage({ accept: () => saving, discard() {} });
        return "interactive";
      },
    });
    const warnings: string[] = [];
    window.showWarningMessage = (message: string) => warnings.push(message);
    const pending = h.connect("https://one.example/");
    await settle();
    const editing = window.current;
    assert.equal(editing.home, "https://one.example/");
    assert.equal(mcpReady(editing), false);
    fail();
    await pending;
    assert.match(warnings[0], /could not be remembered/);
    assert.equal(window.current, editing);
    assert.equal(mcpReady(editing), false);
    assert.equal(h.sockets[0].closed, false);
  },
);
