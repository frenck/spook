import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext, InputBoxOptions, MessageOptions } from "vscode";

import type { Remote } from "../../../../src/connection/session.ts";
import type { HomeData } from "../../../../src/editor/home/home-data.ts";
import { useDutch } from "../../../dutch.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {}, window = {};
  export function chooseDocumentIcon(...args) { return window.pick(...args); }
`);
const { commands, window } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode" || name === "../../icons/icon-picker.ts"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { registerFolderEdits } =
  await import("../../../../src/editor/workspace/categories/edit.ts");
hooks.deregister();

const list = "config/category_registry/list";
const edit = "spook/editor/edit_category";
const category = { category_id: "hall", name: "Hall", icon: "mdi:lamp" };
const rename = "spook.renameCategoryFolder";
const icon = "spook.changeCategoryIcon";
const remove = "spook.deleteCategoryFolder";

function fixture() {
  const handlers = new Map<string, (source: unknown) => Promise<void>>();
  commands.registerCommand = (
    id: string,
    handler: (source: unknown) => Promise<void>,
  ) => handlers.set(id, handler);
  const responses: Record<string, unknown> = {
    [list]: [category, { category_id: "other", name: "Other", icon: null }],
    [edit]: { ...category, name: "Kitchen", deleted: false },
  };
  const calls: unknown[] = [];
  const errors: string[] = [];
  const messages: string[] = [];
  const result = { refreshes: 0, statuses: 0 };
  const remote = {
    home: "https://example.test/",
    address: "https://example.test/",
    name: "Main",
    client: {
      result: { capabilities: ["editor.edit_category"] },
      async request(type: string, fields: unknown) {
        calls.push([type, fields]);
        const reply = responses[type];
        if (reply instanceof Error) throw reply;
        return reply;
      },
    },
  } as unknown as Remote;
  const folder = {
    remote,
    kind: "category",
    scope: "script",
    id: category.category_id,
    label: category.name,
    icon: category.icon,
    children: [],
  };
  let active: Remote | undefined = remote;
  const data = {} as HomeData;
  window.showInputBox = () => " Kitchen ";
  window.pick = () => "mdi:home";
  window.showWarningMessage = () => undefined;
  window.showErrorMessage = (message: string) => errors.push(message);
  window.showInformationMessage = (message: string) => messages.push(message);
  window.setStatusBarMessage = () => result.statuses++;
  registerFolderEdits(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => active,
    () => data,
    () => result.refreshes++,
  );
  return {
    calls,
    responses,
    errors,
    messages,
    result,
    remote,
    folder,
    data,
    run: (id: string, source: unknown = folder) => handlers.get(id)!(source),
    disconnect() {
      active = undefined;
    },
  };
}

test("rename validates sibling names, permits case changes, and writes the reviewed folder once", async () => {
  const h = fixture();
  window.showInputBox = async (options: InputBoxOptions) => {
    assert.equal(options.value, "Hall");
    assert.match(options.title!, /Hall · Main/);
    for (const invalid of ["", " oTHER ", "a/b", "..", "$(tag)"])
      assert.ok(await options.validateInput!(invalid));
    assert.equal(await options.validateInput!("HALL"), undefined);
    return "  Kitchen ";
  };
  await h.run(rename);
  assert.deepEqual(h.calls, [
    [list, { scope: "script" }],
    [
      edit,
      { scope: "script", ...category, change: "rename", value: "Kitchen" },
    ],
  ]);
  assert.deepEqual(h.result, { refreshes: 1, statuses: 1 });
});

test("folder icons use the connected home's picker for both selection and reset", async () => {
  for (const value of ["mdi:home", null]) {
    const h = fixture();
    h.folder.scope = "automation";
    window.pick = (
      data: HomeData,
      title: string,
      current: string,
      here: () => boolean,
    ) => {
      assert.equal(data, h.data);
      assert.match(title, /Hall · Main/);
      assert.equal(current, category.icon);
      assert.ok(here());
      return value;
    };
    h.responses[edit] = { ...category, icon: value, deleted: false };
    await h.run(icon);
    assert.deepEqual(h.calls, [
      [list, { scope: "automation" }],
      [edit, { scope: "automation", ...category, change: "icon", value }],
    ]);
    assert.deepEqual(h.result, { refreshes: 1, statuses: 1 });
  }
});

test("a folder using the default icon sends a null precondition", async () => {
  const h = fixture();
  h.responses[list] = [{ ...category, icon: null }];
  h.responses[edit] = { ...category, icon: "mdi:home", deleted: false };
  await h.run(icon, { ...h.folder, icon: undefined });
  assert.deepEqual(h.calls.at(-1), [
    edit,
    {
      scope: "script",
      ...category,
      icon: null,
      change: "icon",
      value: "mdi:home",
    },
  ]);
  assert.equal(h.result.refreshes, 1);
});

test("only an explicitly confirmed empty category can be deleted", async () => {
  const h = fixture();
  await h.run(remove, { ...h.folder, children: [{}] });
  assert.deepEqual(h.calls, []);
  assert.match(h.messages[0], /empty/);
  await h.run(remove);
  assert.equal(h.calls.length, 1);
  window.showWarningMessage = (
    message: string,
    options: MessageOptions,
    confirm: string,
  ) => {
    assert.match(message, /Hall.*Main/);
    assert.equal(options.modal, true);
    assert.match(options.detail!, /script/);
    return confirm;
  };
  h.responses[edit] = { ...category, deleted: true };
  await h.run(remove);
  assert.deepEqual(h.calls.at(-1), [
    edit,
    { scope: "script", ...category, change: "delete", value: null },
  ]);
  assert.deepEqual(h.result, { refreshes: 1, statuses: 1 });
});

test("wrong homes, roots, dashboards and older connections skip even the lookup", async () => {
  const h = fixture();
  await h.run(rename, { ...h.folder, remote: { ...h.remote } });
  await h.run(icon, { ...h.folder, kind: "script" });
  await h.run(remove, { ...h.folder, scope: "dashboard" });
  h.remote.client.result.capabilities.length = 0;
  await h.run(rename);
  assert.deepEqual(h.calls, []);
});

test("stale, invalid, unchanged and cancelled picks never write", async () => {
  const h = fixture();
  for (const value of [undefined, "Hall", "Other", "../x"]) {
    window.showInputBox = () => value;
    await h.run(rename);
  }
  for (const value of [undefined, category.icon]) {
    window.pick = () => value;
    await h.run(icon);
  }
  h.responses[list] = [{ ...category, icon: "mdi:desk" }];
  await h.run(rename);
  assert.match(h.errors.at(-1)!, /changed/);
  h.responses[list] = [category];
  window.showWarningMessage = () => {
    h.disconnect();
    return "Delete Folder";
  };
  await h.run(remove);
  assert.deepEqual(h.calls, Array(8).fill([list, { scope: "script" }]));
  assert.equal(h.result.refreshes, 0);
});

test("server conflicts, nonempty folders and uncertain replies never retry or claim success", async () => {
  for (const [command, response, pattern] of [
    [remove, Object.assign(new Error(), { code: "not_editable" }), /empty/],
    [rename, Object.assign(new Error(), { code: "conflict" }), /changed/],
    [
      rename,
      Object.assign(new Error(), { code: "invalid_config" }),
      /already in use/,
    ],
    [rename, new Error("offline"), /confirm/],
    [remove, { ...category, deleted: false }, /confirm/],
    [
      rename,
      { ...category, name: "Kitchen", icon: null, deleted: false },
      /confirm/,
    ],
  ] as const) {
    const h = fixture();
    window.showWarningMessage = () => "Delete Folder";
    h.responses[edit] = response;
    await h.run(command);
    assert.equal(h.calls.length, 2);
    assert.match(h.errors[0], pattern);
    assert.deepEqual(h.result, { refreshes: 0, statuses: 0 });
  }
});

test("Dutch category edits translate prompts and feedback but preserve the request scope", async (context) => {
  useDutch(context);
  const h = fixture();
  h.folder.scope = "automation";
  let status = "";
  window.setStatusBarMessage = (message: string) => {
    status = message;
  };
  window.showInputBox = (options: InputBoxOptions) => {
    assert.match(options.prompt!, /automatisering/);
    return "Kitchen";
  };
  await h.run(rename);
  assert.match(status, /Hernoemde Hall naar Kitchen/);
  assert.equal(
    (h.calls[1] as [string, { scope: string }])[1].scope,
    "automation",
  );
  await h.run(remove, { ...h.folder, children: [{}] });
  assert.match(h.messages[0], /Alleen lege mappen/);
});

test("a folder with a joined emoji can be renamed, restyled and deleted", async () => {
  const saved = "\u{1f9d1}\u200d\u{1f373} Cook\u202e";
  const cook = { ...category, name: saved };
  const label = "\u{1f9d1}\u{1f373} Cook";
  for (const [command, change, value, reply] of [
    [rename, "rename", "\u{1f9d1}\u200d\u{1f373} Chef", {}],
    [icon, "icon", "mdi:home", { icon: "mdi:home" }],
    [remove, "delete", null, { deleted: true }],
  ] as const) {
    const h = fixture();
    h.folder.label = label;
    h.responses[list] = [cook];
    h.responses[edit] = {
      ...cook,
      deleted: false,
      ...(change === "rename" && { name: value }),
      ...reply,
    };
    window.showInputBox = async (options: InputBoxOptions) => {
      assert.equal(options.value, label);
      assert.equal(await options.validateInput!(value!), undefined);
      return value;
    };
    window.showWarningMessage = (
      _: string,
      _options: MessageOptions,
      confirm: string,
    ) => confirm;
    await h.run(command);
    assert.deepEqual(h.errors, []);
    assert.deepEqual(h.calls.at(-1), [
      edit,
      { scope: "script", ...cook, change, value },
    ]);
    assert.equal(h.result.refreshes, 1);
  }
});

test("renaming starts from the saved name when it is a valid one", async () => {
  const h = fixture();
  const name = "\u{1f9d1}\u200d\u{1f373} Cook";
  h.folder.label = "\u{1f9d1}\u{1f373} Cook";
  h.responses[list] = [{ ...category, name }];
  window.showInputBox = (options: InputBoxOptions) => options.value;
  await h.run(rename);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.errors, []);
});
