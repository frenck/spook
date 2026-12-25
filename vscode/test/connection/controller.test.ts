import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { useDutch } from "../dutch.ts";
import type { ExtensionContext, Uri } from "vscode";
import { editorAPI } from "../../src/editor/drafts/api.ts";
import { SetupRequired } from "../../src/protocol/setup.ts";
import { studioHome } from "../../src/connection/home.ts";
import { connectSocket } from "../../src/connection/session.ts";
import type { Remote, StudioConnection } from "../../src/connection/session.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = { registerCommand() {}, executeCommand() {} };
  export const env = {}, window = { onDidChangeWindowState() {} }, workspace = {};
  export const FileType = { File: 1 }, ProgressLocation = { Window: 10 };
  export const FileSystemError = {};
  export const Uri = {
    parse: value => value.startsWith("spook-config:") ? { with: () => value } : value,
    joinPath: (uri, name) => ({ ...uri, path: uri.path + "/" + name })
  };
`);
const { workspace, window, env } = await import(api);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, context);
  },
});
const { connectionController } =
  await import("../../src/connection/controller.ts");
hooks.deregister();

const app = () =>
  ({
    home: studioHome,
    address: studioHome,
    client: { close() {} },
  }) as unknown as Remote;

function start({
  saved,
  mounted,
  beside,
  trusted = true,
  roots = ["file"],
  stat = async (path) => ({ type: path.endsWith(".HA_VERSION") ? 0 : 1 }),
  read = async () => "default_config:",
  studio,
  pick = async () => undefined,
  mayResume,
  before,
}: {
  saved?: string;
  mounted?: string;
  beside?: string;
  trusted?: boolean;
  roots?: string[];
  read?: () => Promise<string>;
  stat?: (path: string) => Promise<{ type: number }>;
  studio?: StudioConnection;
  pick?: () => Promise<{ home: string } | undefined>;
  mayResume?: () => Promise<boolean>;
  // What happens while the rest of the extension is being registered.
  before?: (controller: ReturnType<typeof connectionController>) => void;
} = {}) {
  const calls: string[] = [];
  const ended: string[] = [];
  let grant: () => void;
  workspace.isTrusted = trusted;
  workspace.onDidGrantWorkspaceTrust = (listener: () => void) => {
    grant = listener;
  };
  workspace.workspaceFolders = roots.map((scheme, i) => ({
    uri: { scheme, path: "/" + i, toString: () => scheme + ":///" + i },
  }));
  workspace.fs = {
    stat(uri: Uri) {
      calls.push(uri.path);
      return stat(uri.path).then((result) => ({ ...result, size: 100 }));
    },
    readFile: async (uri: Uri) =>
      new TextEncoder().encode(
        uri.path.endsWith("/configuration.yaml") ? await read() : "{}",
      ),
  };
  const context = {
    extension: { packageJSON: { version: "1" } },
    extensionUri: {},
    subscriptions: [],
    workspaceState: { get: () => saved, update() {} },
    // The home of the configuration folder next to the others in this window.
    globalState: {
      get: (_: string, none: unknown) =>
        beside ? [{ home: beside, uri: "spook-config:///1" }] : none,
    },
  } as unknown as ExtensionContext;
  const controller = connectionController(
    context,
    {
      desktop: true,
      pick,
      mayResume,
      async signIn() {
        return undefined;
      },
      async refresh(home) {
        calls.push(home);
        return undefined;
      },
      async studio(...args) {
        calls.push(studioHome);
        if (studio) return studio(...args);
        return app();
      },
    },
    mounted ? { home: mounted, root: {} as Uri } : undefined,
    () => {},
    undefined,
    (home) => void ended.push(home),
  );
  before?.(controller);
  controller.start();
  return {
    ...controller,
    calls,
    ended,
    trust() {
      workspace.isTrusted = true;
      grant();
    },
    dispose() {
      context.subscriptions[0].dispose();
    },
  };
}

test("Studio startup checks direct configuration files only after trust", async () => {
  const controller = start({
    trusted: false,
    roots: ["spook", "file", "file", "vscode-remote"],
    async stat(path) {
      if (path.startsWith("/1/")) throw new Error("Missing");
      return { type: path.startsWith("/2/") ? 2 : 1 };
    },
  });
  assert.deepEqual(controller.calls, []);
  controller.trust();
  await controller.startup();
  assert.deepEqual(controller.calls, [
    "/1/configuration.yaml",
    "/2/configuration.yaml",
    "/3/configuration.yaml",
    studioHome,
  ]);
});

test("Studio stays disconnected without a configuration file", async () => {
  const controller = start({ stat: async () => ({ type: 2 }) });
  await controller.startup();
  assert.deepEqual(controller.calls, ["/0/configuration.yaml"]);
});

test("saved state and mounted homes take precedence over discovery", async () => {
  const home = "https://home.example/";
  for (const [options, expected] of [
    [{ saved: "" }, []],
    [{ saved: home }, [home]],
    [{ saved: studioHome }, [studioHome]],
    [{ mounted: home }, [home]],
    [{ mounted: home, saved: studioHome }, []],
    [{ beside: home, roots: ["file", "spook-config"] }, [home]],
    // Somebody disconnected here, or chose another home.
    [{ beside: home, roots: ["file", "spook-config"], saved: "" }, []],
    [
      { beside: home, roots: ["file", "spook-config"], saved: studioHome },
      [studioHome],
    ],
  ] as const) {
    const controller = start({ ...options } as Parameters<typeof start>[0]);
    await controller.startup();
    assert.deepEqual(controller.calls, expected);
  }
});

for (const action of ["select", "disconnect", "dispose"] as const) {
  test(action + " supersedes a pending Studio check", async () => {
    const controller = start();
    const startup = controller.startup();
    await controller[action]();
    await startup;
    assert.deepEqual(controller.calls, ["/0/configuration.yaml"]);
  });
}

test("who asks before the start hears about the connection that starts", async () => {
  const plain = "http://192.168.1.2:8123/";
  let allow!: (allowed: boolean) => void;
  let settled = false;
  const controller = start({
    saved: plain,
    mayResume: () => new Promise((resolve) => (allow = resolve)),
    before: ({ startup }) => void startup().then(() => (settled = true)),
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  allow(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, true);
  assert.deepEqual(controller.calls, [plain]);

  // Without anything to wait for, nobody waits.
  for (const nothing of [{ saved: "" }, { saved: plain, trusted: false }]) {
    let early!: Promise<unknown>;
    start({ ...nothing, before: ({ startup }) => (early = startup()) });
    assert.equal(await early, undefined);
  }
});

test("removing the root during discovery prevents Studio startup", async () => {
  const controller = start({ roots: ["file", "virtual"] });
  workspace.workspaceFolders.shift();
  await controller.startup();
  assert.deepEqual(controller.calls, ["/0/configuration.yaml"]);
});

test("Studio startup warns once about denied access and ignores a stale reconnect button", async () => {
  const warnings: string[] = [];
  let click!: (button: string) => void;
  window.showWarningMessage = (message: string, button: string) => {
    warnings.push(message);
    assert.equal(button, "Reconnect");
    return new Promise<string>((resolve) => {
      click = resolve;
    });
  };
  const controller = start({
    saved: studioHome,
    async studio() {
      throw Object.assign(new Error("private"), { code: "unauthorized" });
    },
  });
  await controller.startup();
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Studio Code Server.*permission/);
  assert.doesNotMatch(warnings[0], /private|studio-code-server\.invalid/);
  controller.disconnect();
  click("Reconnect");
  await controller.startup();
  assert.deepEqual(controller.calls, [studioHome]);
});

test("Dutch Reconnect on a version warning opens the same home explicitly", async (context) => {
  useDutch(context);
  let attempts = 0;
  window.showWarningMessage = async (_message: string, action: string) => {
    assert.equal(action, "Opnieuw verbinden");
    return action;
  };
  const controller = start({
    saved: studioHome,
    async studio() {
      if (++attempts === 1)
        throw Object.assign(new Error(), { code: "server_too_old" });
      return app();
    },
  });
  await controller.startup();
  await controller.startup();
  assert.equal(attempts, 2);
  assert.equal(controller.session.current?.home, studioHome);
});

test("inactive Studio integration offers a check without blocking startup or opening a stale browser", async () => {
  let answer!: (button: string) => void;
  let notices = 0;
  window.showInformationMessage = (
    message: string,
    action: { title: string },
  ) => {
    assert.match(message, /Studio Code Server.*isn’t running/);
    assert.equal(action.title, "Check Integration");
    notices++;
    return new Promise<string>((resolve) => {
      answer = resolve;
    });
  };
  const controller = start({
    saved: studioHome,
    async studio() {
      throw new SetupRequired("inactive");
    },
  });
  await controller.startup();
  assert.equal(notices, 1);
  controller.disconnect();
  answer("Check Integration");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(controller.calls, [studioHome]);
});

test("disconnecting lets go of a setup offer that nobody answered", async () => {
  let answer!: (button: object) => void;
  let action!: object;
  window.showInformationMessage = (_: string, button: object) => {
    action = button;
    return new Promise((resolve) => (answer = resolve));
  };
  env.openExternal = async () => assert.fail("a late answer opened a browser");
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const controller = start({
    saved: "",
    async studio() {
      throw new SetupRequired("inactive");
    },
  });
  let done = false;
  void controller.select({ home: studioHome }).then(() => (done = true));
  await settle();
  assert.equal(done, false);

  controller.disconnect();
  await settle();
  assert.equal(done, true);
  assert.ok(controller.disconnected());
  answer(action);
  await settle();
  assert.deepEqual(controller.calls, [studioHome]);
});

test("Studio offers setup once somebody connects, and waits for explicit setup and retry", async () => {
  const links: string[] = [];
  workspace.getConfiguration = () => ({
    get: () => "https://home.example/ha/",
  });
  env.openExternal = async (url: string) => {
    links.push(url);
    return true;
  };
  const notices: { message: string; actions: string[] }[] = [];
  let choose!: (action: string) => void;
  window.showInformationMessage = (
    message: string,
    ...actions: { title: string }[]
  ) => {
    notices.push({ message, actions: actions.map((a) => a.title) });
    return new Promise((resolve) => {
      choose = (title) => resolve(actions.find((a) => a.title === title));
    });
  };
  let attempts = 0;
  const controller = start({
    async studio() {
      if (++attempts <= 2) throw new SetupRequired("unconfigured");
      return app();
    },
  });
  await controller.startup();
  assert.equal(attempts, 1);
  assert.equal(notices.length, 0);
  const connecting = controller.select({ home: studioHome });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(notices.length, 1);
  assert.match(
    notices[0].message,
    /Studio Code Server.*installed.*Finish setup/,
  );
  assert.deepEqual(notices[0].actions, ["Set Up Spook", "Retry Connection"]);
  assert.deepEqual(links, []);
  choose("Set Up Spook");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(links, [
    "https://home.example/ha/config/integrations/dashboard/add?domain=spook",
  ]);
  assert.equal(attempts, 2);
  assert.equal(notices.length, 2);
  assert.deepEqual(notices[1].actions, ["Retry Connection"]);
  choose("Retry Connection");
  await connecting;
  assert.equal(attempts, 3);
  assert.equal(controller.session.current?.home, studioHome);
  assert.equal(notices.length, 2);
});

const linkedCases = [
  {
    name: "a disabled entry waits for retry after Check Integration",
    issue: "disabled",
    message: /Spook is disabled/,
    choice: "Retry Connection",
  },
  {
    name: "an inactive entry waits for retry after Check Integration",
    issue: "inactive",
    message: /Spook isn’t running/,
    choice: "Retry Connection",
  },
  {
    name: "a dismissed retry prompt keeps the linked script closed",
    issue: "inactive",
    message: /Spook isn’t running/,
    choice: undefined,
  },
] as const;

for (const { name, issue, message, choice } of linkedCases) {
  test(name, async () => {
    const links: string[] = [];
    workspace.getConfiguration = () => ({
      get: () => "https://home.example/ha/",
    });
    env.openExternal = async (url: string) => {
      links.push(url);
      return true;
    };
    let respond!: (answer?: string) => void;
    window.showInformationMessage = async (
      notice: string,
      action: { title: string },
    ) => {
      if (action.title === "Check Integration") {
        assert.match(notice, message);
        return action;
      }
      assert.equal(action.title, "Retry Connection");
      return new Promise((resolve) => {
        respond = (title) =>
          resolve(title === action.title ? action : undefined);
      });
    };
    const requests: unknown[] = [];
    const controller = start({
      saved: "",
      async studio() {
        if (controller.calls.length === 1) throw new SetupRequired(issue);
        return {
          home: studioHome,
          address: studioHome,
          client: {
            close() {},
            result: { capabilities: ["script.open"] },
            async request(type: string, fields: unknown) {
              requests.push([type, fields]);
            },
          },
        } as unknown as Remote;
      },
    });
    const api = editorAPI(
      () => controller.session.current,
      async () => undefined,
    );
    const ref = { kind: "script", id: "script.bedtime" } as const;
    const opening = controller.linked(studioHome).then((remote) => {
      if (remote) return api.open(remote.home, ref);
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(links, [
      "https://home.example/ha/config/integrations/integration?domain=spook",
    ]);
    assert.deepEqual(controller.calls, [studioHome]);
    assert.deepEqual(requests, []);
    respond(choice);
    await opening;
    if (choice === undefined) {
      assert.deepEqual(controller.calls, [studioHome]);
      assert.deepEqual(requests, []);
    } else {
      assert.deepEqual(controller.calls, [studioHome, studioHome]);
      assert.deepEqual(requests, [
        ["spook/editor/open_script", { entity_id: "script.bedtime" }],
      ]);
    }
  });
}

test("an unrelated configuration.yaml cannot start a Studio session", async () => {
  for (const text of [
    "services: {}",
    "mqtt: {server: mqtt://localhost}",
    "homeassistant: true",
    "homeassistant: false",
    "homeassistant: {enabled: true}\nmqtt: {server: mqtt://localhost}",
    "homeassistant: {enabled: false, discovery_topic: ha}",
    "config:\n  homeassistant: {}",
    "# homeassistant:",
    "script: build",
    "description: |\n  default_config:",
    "[]",
  ]) {
    const controller = start({ read: async () => text });
    await controller.startup();
    assert.deepEqual(
      controller.calls,
      ["/0/configuration.yaml", "/0/.HA_VERSION"],
      text,
    );
  }
});

test("recognized configuration roots at custom locations allow Studio discovery", async () => {
  for (const text of [
    "homeassistant: {}",
    "homeassistant:",
    "homeassistant: !include core.yaml",
    "homeassistant: {packages: !include_dir_named packages}",
    "homeassistant: {enabled: true}\ndefault_config:",
    "mqtt: {}\ninput_boolean: {}",
    "default_config:",
    "automation hall: !include routines.yaml",
    "script: !include_dir_named scripts",
    "input_boolean: {}",
    "automation: [{triggers: [], actions: []}]",
    "script: {welcome: {sequence: []}}",
  ]) {
    const controller = start({ read: async () => text });
    await controller.startup();
    assert.deepEqual(
      controller.calls,
      ["/0/configuration.yaml", studioHome],
      text,
    );
  }
});

test("the Home Assistant version marker permits a minimal root, excluding symlinks", async () => {
  for (const type of [1, 65]) {
    const controller = start({
      read: async () => "{}",
      stat: async (path) => ({ type: path.endsWith(".HA_VERSION") ? type : 1 }),
    });
    await controller.startup();
    assert.equal(controller.calls.includes(studioHome), type === 1);
  }
});

test("discard the result when a workspace is removed during recognition", async () => {
  const controller = start({
    read: async () => {
      workspace.workspaceFolders = [];
      return "homeassistant: {}";
    },
  });
  await controller.startup();
  assert.deepEqual(controller.calls, ["/0/configuration.yaml"]);
});

for (const outcome of ["cancel", "success", "disconnect", "dispose"] as const) {
  test(
    "a connection dropped during Switch Home handles " + outcome,
    async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      let drop!: (reason?: string) => void;
      let choose!: (selection?: { home: string }) => void;
      const controller = start({
        saved: studioHome,
        pick: () =>
          new Promise((resolve) => {
            choose = resolve;
          }),
        async studio(_version, _contract, closed) {
          drop = closed;
          return app();
        },
      });
      const first = await controller.startup();
      assert.ok(first);
      const selection = controller.select();
      drop("disconnected");
      assert.equal(controller.session.current, undefined);
      t.mock.timers.tick(1000);
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(controller.calls, [studioHome]);
      if (outcome === "disconnect" || outcome === "dispose")
        controller[outcome]();
      choose(outcome === "success" ? { home: studioHome } : undefined);
      const replacement = await selection;
      t.mock.timers.tick(1000);
      await controller.startup();
      if (outcome === "cancel" || outcome === "success") {
        assert.deepEqual(controller.calls, [studioHome, studioHome]);
        assert.ok(controller.session.current);
        assert.notEqual(controller.session.current, first);
        if (outcome === "success")
          assert.equal(controller.session.current, replacement);
      } else {
        assert.deepEqual(controller.calls, [studioHome]);
        assert.equal(controller.session.current, undefined);
      }
    },
  );
}

test("the sidebar waits out discovery, reconnects and interactive sign-in", async () => {
  const controller = start();
  assert.equal(controller.disconnected(), false);
  await controller.startup();
  assert.equal(controller.session.current?.home, studioHome);
  assert.equal(controller.disconnected(), false);
  controller.disconnect();
  assert.equal(controller.disconnected(), true);
  const picking = controller.select();
  assert.equal(controller.disconnected(), false);
  await picking;
  assert.equal(controller.disconnected(), true);
  controller.dispose();
  assert.equal(controller.disconnected(), false);
});

test("a new home can drop while the previous debugger is detaching", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const old = "https://previous.example/";
  let drop!: (reason?: string) => void;
  const controller = start({
    saved: old,
    async studio(_version, _contract, closed) {
      drop = closed;
      return app();
    },
  });
  await controller.startup();
  await controller.session.switchTo(
    async () =>
      ({
        home: old,
        address: old,
        client: { close() {} },
        detachDebuggers: new Set([() => new Promise<void>(() => {})]),
      }) as Remote,
  );
  const switching = controller.select({ home: studioHome });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.session.current?.home, studioHome);
  drop("disconnected");
  t.mock.timers.tick(3000);
  await switching;
  t.mock.timers.tick(1000);
  await controller.startup();
  assert.deepEqual(controller.calls, [old, studioHome, studioHome]);
  assert.equal(controller.session.current?.home, studioHome);
  controller.dispose();
});

function studioFixture() {
  const contract = {
    protocol_min: 1,
    protocol_max: 1,
    homeassistant_min: "2026.12.1",
  };
  const sockets: WebSocket[] = [];
  const sent: string[] = [];
  let closes = 0;
  const controller = start({
    saved: studioHome,
    studio(version, _, closed, signal) {
      const socket = {
        send(data: string) {
          sent.push(JSON.parse(data).type);
        },
        close() {
          closes++;
        },
      } as unknown as WebSocket;
      sockets.push(socket);
      return connectSocket(
        { home: studioHome, address: studioHome },
        socket,
        "fixture",
        version,
        contract,
        closed,
        undefined,
        signal,
      );
    },
  });
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  async function handshake() {
    await flush();
    const socket = sockets.at(-1)!;
    function receive(message: object) {
      socket.onmessage?.(
        new MessageEvent("message", { data: JSON.stringify(message) }),
      );
    }
    function success(id: number, result: unknown) {
      receive({ type: "result", id, success: true, result });
    }
    receive({ type: "auth_required" });
    receive({ type: "auth_ok", ha_version: contract.homeassistant_min });
    success(1, {
      ...contract,
      protocol: 1,
      version: "1.2.3",
      reason: null,
      capabilities: [],
    });
    await flush();
    assert.equal(sent.at(-1), "get_config");
    return { socket, success, receive };
  }
  return { controller, handshake, sent, sockets, closes: () => closes };
}

test("disconnect cancels a stalled configuration request", async () => {
  const { controller, handshake, closes } = studioFixture();
  const startup = controller.startup();
  await handshake();
  await controller.disconnect();
  assert.equal(closes(), 1);
  assert.equal(await startup, undefined);
  assert.equal(controller.session.current, undefined);
});

test("restarting Home Assistant discards stale subscriptions and never repeats a save", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { controller, handshake, sent, sockets } = studioFixture();
  const first = await handshake();
  first.success(2, {});
  const remote = await controller.startup();
  assert.ok(remote);
  let events = 0;
  const listening = remote.client.subscribe(
    "subscribe_events",
    {},
    () => events++,
  );
  first.success(3, null);
  const stop = await listening;
  const save = "spook/editor/save_automation";
  const writing = remote.client.request(save);
  first.socket.onclose?.({} as CloseEvent);
  await assert.rejects(writing, { code: "uncertain_save" });
  t.mock.timers.tick(1000);
  const second = await handshake();
  second.success(2, {});
  await controller.startup();
  first.receive({ type: "event", id: 3, event: {} });
  stop();
  assert.equal(events, 0);
  assert.equal(sockets.length, 2);
  assert.equal(sent.filter((type) => type === save).length, 1);
  assert.equal(sent.at(-1), "get_config");
  assert.ok(controller.session.current);
  assert.notEqual(controller.session.current, remote);
  controller.dispose();
});

test("a silent socket reconnects without replaying an in-flight save", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { controller, handshake, sent, sockets, closes } = studioFixture();
  const first = await handshake();
  first.success(2, {});
  const remote = await controller.startup();
  assert.ok(remote);
  t.mock.timers.tick(45_000);
  assert.equal(sent.at(-1), "ping");
  const save = "spook/editor/save_automation";
  const writing = remote.client.request(save);
  t.mock.timers.tick(14_999);
  assert.equal(closes(), 0);
  t.mock.timers.tick(1);
  await assert.rejects(writing, { code: "uncertain_save" });
  assert.equal(closes(), 1);
  assert.equal(controller.session.current, undefined);
  t.mock.timers.tick(1000);
  const second = await handshake();
  second.success(2, {});
  await controller.startup();
  first.receive({ type: "pong", id: 3 });
  assert.equal(sockets.length, 2);
  assert.equal(sent.filter((type) => type === save).length, 1);
  assert.ok(controller.session.current);
  controller.dispose();
  t.mock.timers.tick(120_000);
  assert.equal(sent.at(-1), "get_config");
  assert.equal(sockets.length, 2);
});

for (const [reason, revoked] of [
  ["auth_invalid", true],
  ["unauthorized", true],
  ["disconnected", false],
  ["timeout", false],
  ["server_too_old", false],
  [undefined, false],
] as const) {
  test(`a connection lost to ${reason} ${revoked ? "ends" : "keeps"} the sign-in`, async () => {
    let close!: (reason?: string) => void;
    const controller = start({
      saved: studioHome,
      async studio(_version, _contract, closed) {
        close = closed;
        return app();
      },
    });
    await controller.startup();
    assert.deepEqual(controller.ended, []);
    close(reason);
    assert.deepEqual(controller.ended, revoked ? [studioHome] : []);
    controller.dispose();
  });
}

test("a home that refuses the saved sign-in ends it, one that is away does not", async () => {
  window.showWarningMessage = async () => undefined;
  for (const [code, revoked] of [
    ["auth_invalid", true],
    ["client_too_old", false],
  ] as const) {
    const controller = start({
      saved: studioHome,
      async studio() {
        throw Object.assign(new Error("private"), { code });
      },
    });
    await controller.startup();
    assert.deepEqual(controller.ended, revoked ? [studioHome] : []);
  }

  const controller = start({
    saved: studioHome,
    async studio() {
      return app();
    },
  });
  await controller.startup();
  controller.disconnect();
  assert.deepEqual(controller.ended, []);
});
