import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import type { ExtensionContext } from "vscode";
import { endpoint, studioHome } from "../../src/connection/home.ts";
import { studioConnection } from "../../src/desktop/studio.ts";
import { mcpAddress } from "../../src/connection/mcp/endpoint.ts";

const app = { HASS_SERVER: "http://supervisor/core", HASS_TOKEN: "app-only" };
const contract = {
  protocol_min: 1,
  protocol_max: 1,
  homeassistant_min: "2026.12.1",
};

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
 export const QuickPickItemKind={Separator:-1},commands={},workspace={},window={},env={},Uri={joinPath:()=>"",parse:value=>value};
 export const ProgressLocation={},FileSystemError={},StatusBarAlignment={Left:1};
 export const registerMcp=()=>()=>{},newCommand=()=>{};
 export const registerDocuments=()=>remote=>{window.current=remote};
`);
const { commands, workspace, window, env } = await import(api);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return [
      "vscode",
      "./connection/mcp/provider.ts",
      "./editor/documents.ts",
      "./editor/drafts/create-editor.ts",
    ].includes(name)
      ? { shortCircuit: true, url: api }
      : next(name, ctx);
  },
});
const { register } = await import("../../src/extension.ts");
hooks.deregister();

function host(t: TestContext, trusted: boolean, remembered?: string) {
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
            frame.type === "get_config"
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
  const context = {
    subscriptions: [],
    workspaceState: {
      get: (_: string, fallback?: string) => remembered ?? fallback,
      update: (_: string, value: string) => {
        remembered = value;
      },
    },
    extension: { packageJSON: { version: "1.2.3" } },
  } as unknown as ExtensionContext;
  let choice = studioHome;
  const oauth: string[] = [];
  const studio = studioConnection(app, () => workspace.isTrusted)!;
  const disconnect = register(
    context,
    async (home) => {
      oauth.push(home);
      return "interactive";
    },
    async () => ({ home: choice }),
    async (home) => {
      oauth.push(home);
      return "refreshed";
    },
    studio,
  );
  t.after(() => disconnect());
  return {
    sockets,
    oauth,
    external,
    errors,
    studio,
    remembered: () => remembered,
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

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test("trust gates both interactive and automatic app connections and is checked on every socket", async (t) => {
  const h = host(t, false);
  await h.connect(studioHome);
  assert.equal(h.errors.length, 1);
  assert.throws(() => h.studio("1.2.3", contract, () => {}), /trust/i);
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
      ["auth", "spook/editor/compatibility", "get_config"],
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
