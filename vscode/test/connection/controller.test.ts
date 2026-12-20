import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext, StatusBarItem, Uri } from "vscode";
import { SetupRequired } from "../../src/protocol/setup.ts";
import { studioHome } from "../../src/connection/home.ts";
import type { Remote } from "../../src/connection/session.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = { registerCommand() {}, executeCommand() {} };
  export const env = {}, window = {}, workspace = {};
  export const FileType = { File: 1 };
  export const Uri = {
    joinPath: (uri, name) => ({ ...uri, path: uri.path + "/" + name })
  };
`);
const { workspace, window } = await import(api);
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
  stat = async () => ({ type: 1 }),
  studio,
}: {
  saved?: string;
  mounted?: string;
  trusted?: boolean;
  roots?: string[];
  stat?: (path: string) => Promise<{ type: number }>;
  studio?: () => Promise<Remote>;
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
      return stat(uri.path);
    },
    readFile: async () => new TextEncoder().encode("{}"),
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
      async pick() {
        return undefined;
      },
      async signIn() {
        return undefined;
      },
      async refresh(home) {
        calls.push(home);
        return undefined;
      },
      async studio() {
        calls.push(studioHome);
        if (studio) return studio();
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
