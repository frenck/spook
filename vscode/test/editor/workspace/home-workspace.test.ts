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
  export class TabInputText {}
  export class TabInputTextDiff {}
  export class TabInputNotebook {}
  export const env = {}, UIKind = { Desktop: 1, Web: 2 };
  export const Uri = {
    from: ({scheme, authority, path}) => ({
      scheme, authority, path,
      toString: () => scheme + "://" + encodeURIComponent(authority.toLowerCase()) + path,
    }),
    parse: value => ({with: ({authority})=>Uri.from({scheme:"spook-config",authority,path:new URL(value).pathname})}),
  };
`);
const { commands, window, env, UIKind, workspace, TabInputText } = await import(
  api
);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, context);
  },
});
const { chooseHomeWorkspace, enterHomeWorkspace, workspaceLabel } =
  await import("../../../src/editor/workspace/home-workspace.ts");
hooks.deregister();

function host(home = "https://home.example/", ui = UIKind.Desktop) {
  env.uiKind = ui;
  workspace.isTrusted = true;
  workspace.workspaceFile = undefined;
  workspace.workspaceFolders = undefined;
  window.tabGroups = { all: [] };
  const remote = {
    home,
    name: "My Home",
    client: {
      request: async () => ({ files: ["configuration.yaml"] }),
      result: { capabilities: ["editor.configuration_files"] },
    },
  } as unknown as Remote;
  let active = remote;
  const choices: string[][] = [];
  const opened: { root: string; options: unknown }[] = [];
  const labels: string[] = [];
  let roots: { home: string; uri: string }[] = [];
  let writes = 0;
  let pick: number | undefined;
  let change: string | undefined;
  window.showInformationMessage = async (
    message: string,
    options: MessageOptions,
    ...items: { title: string }[]
  ) => {
    assert.match(message, /My Home/);
    assert.ok(options.modal);
    assert.doesNotMatch(options.detail!, /studio-code-server.invalid/);
    choices.push(items.map((item) => item.title));
    if (change === "dialog") active = { ...remote };
    return pick === undefined ? undefined : items[pick];
  };
  commands.executeCommand = async (id: string, root: Uri, options: unknown) => {
    assert.equal(id, "vscode.openFolder");
    labels.push(root.authority);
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
        if (change === "project") workspace.workspaceFolders = [{}];
      },
    },
  } as unknown as ExtensionContext;
  return {
    labels,
    bindings: () => roots,
    mountOldConfiguration() {
      const uri = "spook-config://home-previous/home.example/config";
      roots.push({ home, uri });
      workspace.workspaceFolders = [
        {
          uri: {
            scheme: "spook-config",
            authority: "home-previous",
            toString: () => uri,
          },
        },
      ];
    },
    mountLegacy() {
      const uri = "spook://home-previous/home.example";
      roots.push({ home, uri });
      workspace.workspaceFolders = [
        { uri: { scheme: "spook", toString: () => uri } },
      ];
    },
    choices,
    opened,
    remote,
    enter(drafts = false, saved = true, replace = false) {
      if (replace) change = "binding";
      return enterHomeWorkspace(
        context,
        remote,
        () => active,
        async () => saved,
        async () => drafts,
      );
    },
    async openProjectDuringBinding() {
      change = "project";
      await enterHomeWorkspace(
        context,
        remote,
        () => active,
        async () => true,
        async () => false,
      );
    },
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
  assert.match(
    h.opened[0].root,
    /^spook-config:\/\/my%20home\/home-[a-f0-9-]+\/config$/,
  );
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

test("Connect opens an empty desktop on the same stable root as the manual command", async () => {
  const h = host();
  await h.enter();
  assert.deepEqual(h.choices, []);
  assert.deepEqual(h.opened[0].options, { forceReuseWindow: true });
  await h.choose(0);
  assert.equal(h.opened[0].root, h.opened[1].root);
  assert.equal(h.writes(), 1);
});

test("Connect leaves projects, web, untrusted, unsupported and temporary sessions in place", async () => {
  for (const condition of [
    "folder",
    "workspace",
    "web",
    "untrusted",
    "missing",
    "session",
    "studio",
    "replaced",
  ]) {
    const h = host(
      condition === "studio" ? studioHome : undefined,
      condition === "web" ? UIKind.Web : UIKind.Desktop,
    );
    if (condition === "folder") workspace.workspaceFolders = [{}];
    if (condition === "workspace") workspace.workspaceFile = {};
    if (condition === "untrusted") workspace.isTrusted = false;
    if (condition === "missing")
      Object.assign(h.remote.client.result, { capabilities: [] });
    await h.enter(false, condition !== "session", condition === "replaced");
    assert.deepEqual(h.opened, [], condition);
    assert.equal(h.writes(), condition === "replaced" ? 1 : 0, condition);
  }
});

test("closed recovery copies, editors and dirty tabs keep their original window", async () => {
  for (const work of ["draft", "file", "dirty"]) {
    const h = host();
    if (work !== "draft")
      window.tabGroups.all = [
        { tabs: [{ isDirty: work === "dirty", input: new TabInputText() }] },
      ];
    let accept = false;
    window.showInformationMessage = async (_: string, action: string) => {
      assert.equal(action, "Open in New Window");
      return accept ? action : undefined;
    };
    await h.enter(work === "draft");
    assert.equal(h.writes(), 0);
    accept = true;
    await h.enter(work === "draft");
    assert.deepEqual(h.opened[0].options, { forceNewWindow: true });
  }
});

test("a folder opened while recording the home wins over automatic entry", async () => {
  const h = host();
  await h.openProjectDuringBinding();
  assert.equal(h.writes(), 1);
  assert.deepEqual(h.opened, []);
});

test("Connect from a managed-only workspace opens real files separately without a prompt", async () => {
  const h = host();
  h.mountLegacy();
  await h.enter(true);
  assert.deepEqual(h.choices, []);
  assert.equal(h.opened.length, 1);
  assert.match(h.opened[0].root, /^spook-config:/);
  assert.deepEqual(h.opened[0].options, { forceNewWindow: true });
});

test("equal display names keep distinct workspace IDs and reopen with original casing", async () => {
  const h = host();
  await h.enter();
  await h.choose(0);
  assert.deepEqual(h.labels, ["My Home", "My Home"]);
  const other = host("https://other.example/");
  await other.enter();
  assert.notEqual(h.opened[0].root, other.opened[0].root);
  assert.deepEqual(other.labels, ["My Home"]);
  assert.equal(workspaceLabel("  Canal  House  "), "Canal House");
  assert.equal(workspaceLabel("Étage / Süd"), "Étage Süd");
  assert.equal(workspaceLabel("://@#?"), "Home Assistant");
});

test("moving an old configuration to a named window keeps its original binding and allows cancellation", async () => {
  const h = host();
  h.mountOldConfiguration();
  const original = h.bindings()[0];
  await h.choose();
  assert.equal(h.opened.length, 0);
  assert.deepEqual(h.bindings(), [original]);
  await h.choose(0);
  assert.deepEqual(h.opened[0].options, { forceNewWindow: true });
  assert.equal(h.labels[0], "My Home");
  assert.deepEqual(h.bindings()[1], original);
});

test("an unreadable sharing list offers a copyable setup example and a fresh workspace choice", async () => {
  const h = host();
  Object.assign(h.remote.client, { request: async () => ({ files: null }) });
  const prompts: { message: string; args: (string | MessageOptions)[] }[] = [];
  const answers = ["Show Setup Example", "Copy Example", "Retry"];
  window.showInformationMessage = async (
    message: string,
    ...args: ({ title: string } | MessageOptions)[]
  ) => {
    prompts.push({
      message,
      args: args.map((item) => ("title" in item ? item.title : item)),
    });
    const answer = answers.shift();
    return args.find((item) => "title" in item && item.title === answer);
  };
  let copied = "";
  env.clipboard = {
    writeText: async (example: string) => {
      copied = example;
    },
  };
  const calls: string[] = [];
  commands.executeCommand = async (command: string) => calls.push(command);
  await h.choose();
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(prompts[0].message, /could not read spook-workspace.json/);
  assert.deepEqual(prompts[0].args, [
    "Show Setup Example",
    "Retry",
    "Show Home",
  ]);
  const detail = (prompts[1].args[0] as MessageOptions).detail!;
  assert.ok(detail.includes(copied));
  assert.match(detail, /Auto Save/);
  assert.deepEqual(JSON.parse(copied), {
    files: ["configuration.yaml"],
    writable: ["configuration.yaml"],
  });
  assert.deepEqual(prompts[2].args, ["Retry", "Show Home"]);
  assert.deepEqual(calls, ["spook.openWorkspace"]);
  assert.equal(h.writes(), 0);
});

test("an empty sharing list can reveal managed items without mounting a folder", async () => {
  const h = host();
  Object.assign(h.remote.client, { request: async () => ({ files: [] }) });
  const calls: string[] = [];
  commands.executeCommand = async (command: string) => calls.push(command);
  let message = "";
  window.showInformationMessage = async (
    text: string,
    ...items: { title: string }[]
  ) => {
    message = text;
    return items.find((item) => item.title === "Show Home");
  };
  await h.choose();
  assert.match(message, /shares no files or folders/);
  assert.deepEqual(calls, ["spook.home.focus"]);
  assert.equal(h.writes(), 0);
});

test("a home that never shared files is not a broken one, and needs none", async () => {
  const h = host();
  const messages: string[] = [];
  window.showInformationMessage = async (message: string) => {
    messages.push(message);
  };
  for (const result of [
    { files: null, missing: true },
    // An integration that cannot tell leaves it out.
    { files: null },
    { files: null, missing: "yes" },
    { files: [] },
  ]) {
    Object.assign(h.remote.client, { request: async () => result });
    await h.choose();
  }
  assert.match(messages[0], /has no spook-workspace.json yet/);
  assert.match(messages[0], /scripts, scenes and dashboards need no files/);
  assert.match(messages[1], /could not read/);
  assert.equal(messages[2], messages[1]);
  assert.match(messages[3], /shares no files or folders/);
});

test("Connect never talks about files, whatever the home shares", async () => {
  const h = host();
  window.showInformationMessage = window.showErrorMessage = async () =>
    assert.fail("Nobody asked for files");
  for (const request of [
    async () => ({ files: null, missing: true }),
    async () => ({ files: null }),
    async () => ({ files: [] }),
    async () => {
      throw new Error("offline");
    },
  ]) {
    Object.assign(h.remote.client, { request });
    await h.enter();
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(h.opened, []);
});

test("an ignored answer about files holds nothing up, and a late choice needs trust", async () => {
  const h = host();
  Object.assign(h.remote.client, { request: async () => ({ files: [] }) });
  let answer!: (choice: string) => void;
  window.showInformationMessage = () =>
    new Promise<string>((resolve) => {
      answer = resolve;
    });
  const calls: string[] = [];
  commands.executeCommand = async (command: string) => calls.push(command);
  await h.choose();
  workspace.isTrusted = false;
  answer("Retry");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, []);
  assert.equal(h.writes(), 0);
});
