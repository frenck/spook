import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext, InputBoxOptions } from "vscode";

import type { Remote } from "../../../../src/connection/session.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent("export const window={}, commands={};");
const { window, commands } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { categoryFolders, registerNewFolder } =
  await import("../../../../src/editor/workspace/categories/folders.ts");
hooks.deregister();

const list = "config/category_registry/list";
const create = "config/category_registry/create";
const existing = { category_id: "old", name: "Hallway", icon: null };

function fixture() {
  let run!: (source?: unknown) => Promise<void>;
  commands.registerCommand = (id: string, handler: typeof run) => {
    assert.equal(id, "spook.newCategoryFolder");
    run = handler;
  };
  const calls: unknown[] = [];
  const prompts: InputBoxOptions[] = [];
  const errors: string[] = [];
  const outcome = { refreshes: 0, successes: 0 };
  const replies: Record<string, unknown> = {
    [list]: [existing],
    [create]: { category_id: "new", name: "Kitchen" },
  };
  window.showInputBox = (options: InputBoxOptions) => {
    prompts.push(options);
    return "  Kitchen ";
  };
  window.showErrorMessage = (message: string) => errors.push(message);
  window.showInformationMessage = () => {};
  window.setStatusBarMessage = () => outcome.successes++;
  const remote = {
    name: "Main home",
    home: "https://example.test/",
    address: "https://example.test/",
    client: {
      result: { capabilities: ["editor.change_category"] },
      async request(type: string, fields: unknown) {
        calls.push([type, fields]);
        const reply = replies[type];
        if (reply instanceof Error) throw reply;
        return reply;
      },
    },
  } as unknown as Remote;
  let active: Remote | undefined = remote;
  registerNewFolder(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => active,
    () => outcome.refreshes++,
  );
  const root = {
    remote,
    kind: "script",
    label: "Scripts",
    categories: [],
    children: [],
  };
  return {
    run,
    root,
    remote,
    replies,
    calls,
    outcome,
    prompts,
    errors,
    disconnect() {
      active = undefined;
    },
  };
}

test("list existing categories including empty folders within one scope", async () => {
  const { remote, calls } = fixture();
  assert.deepEqual(await categoryFolders(remote, "automation"), [
    { id: "old", name: "Hallway", saved: "Hallway" },
  ]);
  remote.client.result.capabilities.length = 0;
  assert.deepEqual(await categoryFolders(remote, "script"), []);
  assert.deepEqual(calls, [[list, { scope: "automation" }]]);
});

test("show the home and root, then create one trimmed category and refresh", async () => {
  const { run, root, prompts, calls, outcome } = fixture();
  await run(root);
  assert.match(prompts[0].title!, /Scripts · Main home/);
  assert.match(prompts[0].prompt!, /script category.*Main home/);
  for (const name of [
    "",
    "  ",
    ".",
    "..",
    "a/b",
    "a\\b",
    "bad\nname",
    "$(file)",
    " hALLWAY ",
  ])
    assert.ok(await prompts[0].validateInput!(name), name);
  assert.equal(await prompts[0].validateInput!("Kitchen"), undefined);
  assert.deepEqual(calls, [
    [list, { scope: "script" }],
    [create, { scope: "script", name: "Kitchen" }],
  ]);
  assert.deepEqual(outcome, { refreshes: 1, successes: 1 });
});

test("require a current supported root folder and disallow nested categories", async () => {
  const { run, root, remote, calls } = fixture();
  await run();
  await run({ ...root, kind: "dashboard" });
  await run({ ...root, kind: "category", scope: "script" });
  await run({ ...root, remote: { ...remote } });
  await run({ ...root, unavailable: true });
  remote.client.result.capabilities.length = 0;
  await run(root);
  assert.deepEqual(calls, []);
});

test("a stale picker, duplicate, cancellation or failed lookup never creates a folder", async () => {
  for (const reason of [
    "switch",
    "duplicate",
    "cancel",
    "malformed",
    "offline",
  ]) {
    const { run, root, replies, disconnect, calls } = fixture();
    if (reason === "switch")
      window.showInputBox = () => {
        disconnect();
        return "Kitchen";
      };
    if (reason === "duplicate") window.showInputBox = () => "HALLWAY";
    if (reason === "cancel") window.showInputBox = () => undefined;
    if (reason === "malformed") replies[list] = [existing, existing];
    if (reason === "offline") replies[list] = new Error("offline");
    await run(root);
    assert.deepEqual(calls, [[list, { scope: "script" }]], reason);
  }
});

test("a raced duplicate or ambiguous response does not trigger a retry or success", async () => {
  for (const failure of [
    Object.assign(new Error(), { code: "invalid_info" }),
    new Error("timeout"),
    existing,
    null,
    { name: "Kitchen", category_id: "old" },
  ]) {
    const { run, root, replies, calls, errors, outcome } = fixture();
    replies[create] = failure;
    await run(root);
    assert.equal(calls.length, 2);
    assert.match(errors[0], /Refresh/);
    assert.deepEqual(outcome, { refreshes: 0, successes: 0 });
  }
});
