import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext, StatusBarItem, Uri } from "vscode";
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
const { workspace } = await import(api);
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
}: {
  saved?: string;
  mounted?: string;
  trusted?: boolean;
  roots?: string[];
  stat?: (path: string) => Promise<{ type: number }>;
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
