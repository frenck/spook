import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext, StatusBarItem, Uri } from "vscode";
import { editorAPI } from "../../src/editor/drafts/api.ts";
import { SetupRequired } from "../../src/protocol/setup.ts";
import { studioHome } from "../../src/connection/home.ts";
import type { Remote, StudioConnection } from "../../src/connection/session.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = { registerCommand() {}, executeCommand() {} };
  export const env = {}, window = {}, workspace = {};
  export const FileType = { File: 1 };
  export const Uri = {
    parse: value => value,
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

function start({
  saved,
  mounted,
  trusted = true,
  roots = ["file"],
  stat = async (path) => ({ type: path.endsWith(".HA_VERSION") ? 0 : 1 }),
  read = async () => "default_config:",
  studio,
  pick = async () => undefined,
}: {
  saved?: string;
  mounted?: string;
  trusted?: boolean;
  roots?: string[];
  read?: () => Promise<string>;
  stat?: (path: string) => Promise<{ type: number }>;
  studio?: StudioConnection;
  pick?: () => Promise<{ home: string } | undefined>;
} = {}) {
  const calls: string[] = [];
  let grant: () => void;
  workspace.isTrusted = trusted;
  workspace.onDidGrantWorkspaceTrust = (listener: () => void) => {
    grant = listener;
  };
  workspace.workspaceFolders = roots.map((scheme, i) => ({
    uri: { scheme, path: "/" + i, toString: () => scheme + ":/" + i },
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
  } as unknown as ExtensionContext;
  const controller = connectionController(
    context,
    {
      desktop: true,
      pick,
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
        return { home: studioHome, client: { close() {} } } as Remote;
      },
    },
    mounted ? { home: mounted, root: {} as Uri } : undefined,
    { show() {} } as StatusBarItem,
    () => {},
  );
  controller.start();
  return {
    ...controller,
    calls,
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
  ] as const) {
    const controller = start(options);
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

test("Reconnect on a version warning opens the same home explicitly", async () => {
  let attempts = 0;
  window.showWarningMessage = async () => "Reconnect";
  const controller = start({
    saved: studioHome,
    async studio() {
      if (++attempts === 1)
        throw Object.assign(new Error(), { code: "server_too_old" });
      return { home: studioHome, client: { close() {} } } as Remote;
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
  window.showInformationMessage = (message: string, action: string) => {
    assert.match(message, /Studio Code Server.*isn’t running/);
    assert.equal(action, "Check Integration");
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

test("Studio startup offers setup once and waits for explicit setup and retry", async () => {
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
  window.showInformationMessage = (message: string, ...actions: string[]) => {
    notices.push({ message, actions });
    return new Promise<string>((resolve) => {
      choose = resolve;
    });
  };
  let attempts = 0;
  const controller = start({
    async studio() {
      if (++attempts === 1) throw new SetupRequired("unconfigured");
      return { home: studioHome, client: { close() {} } } as Remote;
    },
  });
  await controller.startup();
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
  assert.equal(attempts, 1);
  assert.equal(notices.length, 2);
  assert.deepEqual(notices[1].actions, ["Retry Connection"]);
  choose("Retry Connection");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(attempts, 2);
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
    window.showInformationMessage = async (notice: string, action: string) => {
      if (action === "Check Integration") {
        assert.match(notice, message);
        return action;
      }
      assert.equal(action, "Retry Connection");
      return new Promise<string | undefined>((resolve) => {
        respond = resolve;
      });
    };
    const requests: unknown[] = [];
    const controller = start({
      saved: "",
      async studio() {
        if (controller.calls.length === 1) throw new SetupRequired(issue);
        return {
          home: studioHome,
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
          return { home: studioHome, client: { close() {} } } as Remote;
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
