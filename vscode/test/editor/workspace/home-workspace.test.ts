import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext, MessageOptions, Uri } from "vscode";
import { studioHome } from "../../../src/connection/home.ts";
import type { Remote } from "../../../src/connection/session.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {}, workspace = {}, window = {}, FileSystemError = {};
  export const env = {}, UIKind = { Desktop: 1, Web: 2 };
  export const Uri = {
    from: ({scheme, authority, path}) => new URL(scheme + "://" + authority + path),
    parse: value => new URL(value),
  };
`);
const { commands, window, env, UIKind } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, context);
  },
});
const { chooseHomeWorkspace } =
  await import("../../../src/editor/workspace/home-workspace.ts");
hooks.deregister();

function host(home = "https://home.example/", ui = UIKind.Desktop) {
  env.uiKind = ui;
  const remote = {
    home,
    name: "My Home",
    client: { result: { capabilities: ["editor.files"] } },
  } as unknown as Remote;
  let active = remote;
  const choices: string[][] = [];
  const opened: { root: string; options: unknown }[] = [];
  let roots: { home: string; uri: string }[] = [];
  let writes = 0;
  let pick: number | undefined;
  let change: string | undefined;
  window.showInformationMessage = async (
    message: string,
    options: MessageOptions,
    ...items: string[]
  ) => {
    assert.match(message, /My Home/);
    assert.ok(options.modal);
    assert.doesNotMatch(options.detail!, /studio-code-server.invalid/);
    choices.push(items);
    if (change === "dialog") active = { ...remote };
    return pick === undefined ? undefined : items[pick];
  };
  commands.executeCommand = async (id: string, root: Uri, options: unknown) => {
    assert.equal(id, "vscode.openFolder");
    opened.push({ root: root.toString(), options });
  };
  const context = {
    globalState: {
      get: () => roots,
      async update(key: string, value: typeof roots) {
        assert.equal(key, "spook.workspaceRoots");
        writes++;
        roots = value;
        if (change === "binding") active = { ...remote };
      },
    },
  } as unknown as ExtensionContext;
  return {
    choices,
    opened,
    writes: () => writes,
    async choose(index?: number, replace?: "dialog" | "binding") {
      pick = index;
      change = replace;
      await chooseHomeWorkspace(context, remote, () => active);
    },
  };
}

test("desktop offers a separate window first and reuses the same home binding for either choice", async () => {
  const h = host();
  await h.choose(0);
  await h.choose(1);
  assert.deepEqual(h.choices[0], ["Open in New Window", "Open in This Window"]);
  assert.equal(h.writes(), 1);
  assert.equal(h.opened.length, 2);
  assert.match(h.opened[0].root, /^spook:\/\/home-[a-f0-9-]+\/home\.example$/);
  assert.equal(h.opened[0].root, h.opened[1].root);
  assert.deepEqual(
    h.opened.map((item) => item.options),
    [{ forceNewWindow: true }, { forceReuseWindow: true }],
  );
});

test("Studio and web keep the single same-window action", async () => {
  for (const studio of [true, false]) {
    const h = studio ? host(studioHome) : host(undefined, UIKind.Web);
    await h.choose(0);
    assert.deepEqual(h.choices, [["Open Workspace"]]);
    assert.deepEqual(h.opened[0].options, { forceReuseWindow: true });
  }
});

test("cancelled or superseded choices never open a workspace", async () => {
  for (const stage of ["cancel", "dialog", "binding"] as const) {
    const h = host();
    if (stage === "cancel") await h.choose();
    else await h.choose(0, stage);
    assert.equal(h.writes(), stage === "binding" ? 1 : 0);
    assert.deepEqual(h.opened, []);
  }
});
