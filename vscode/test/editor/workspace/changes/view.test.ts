import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";

import type { LocalDraft } from "../../../../src/editor/drafts/restore.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
 export const commands={},window={},workspace={};
 export class EventEmitter{constructor(){this.event=this}fire(rows){this.last=rows}}
 export class ThemeIcon{}
 export class TreeItem{constructor(label){this.label=label}}
 export const TreeItemCollapsibleState={Expanded:2};
`);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, context);
  },
});
const { commands, window, workspace } = await import(api);
const { identity } = await import("../../../../src/editor/drafts/draft.ts");
const { registerLocalDrafts } =
  await import("../../../../src/editor/workspace/changes/view.ts");
hooks.deregister();

async function host(
  overrides: Partial<LocalDraft> = {},
  checkError?: string,
  // A home that is still starting is not asked about the drafts by itself.
  { starting = true, keptInBrowser = false } = {},
) {
  const handlers = new Map();
  const calls: unknown[] = [];
  commands.registerCommand = (name: string, fn: unknown) =>
    handlers.set(name, fn);
  commands.executeCommand = (...args: unknown[]) => calls.push(args);
  const entry: LocalDraft = {
    home: "https://kitchen.example",
    ref: { kind: "script", id: "script.greet" },
    revision: "one",
    id: "digest",
    key: "private-key",
    dirty: true,
    name: "Greeting",
    hasOriginal: true,
    ...overrides,
  };
  const state = {
    reads: 0,
    opened: 0,
    key: entry.key,
    previews: [] as boolean[],
    found: [entry],
    unreadable: 0,
    known: new Map<string, LocalDraft | null>(),
    gone: false,
  };
  const doc = { uri: "spook://test", isDirty: true };
  const view: any = {
    visible: false,
    onDidChangeVisibility(fn: unknown) {
      this.visibility = fn;
    },
    onDidCollapseElement(fn: unknown) {
      this.collapse = fn;
    },
    onDidExpandElement(fn: unknown) {
      this.expand = fn;
    },
  };
  window.createTreeView = (_: string, config: any) => {
    view.provider = config.treeDataProvider;
    return view;
  };
  window.activeTextEditor = undefined;
  window.showTextDocument = (_: unknown, options: { preview: boolean }) => {
    state.previews.push(options.preview);
    window.activeTextEditor = { document: doc };
    state.opened++;
  };
  workspace.onDidChangeTextDocument =
    workspace.onDidOpenTextDocument =
    workspace.onDidSaveTextDocument =
      () => {};
  workspace.onDidCloseTextDocument = (fn: unknown) => (view.closed = fn);
  window.onDidChangeWindowState = (fn: unknown) => (view.focus = fn);
  const house = {
    remote: { home: entry.home, starting } as any,
    away: undefined as any,
    revision: "two",
    asked: 0,
    progress: 0,
  };
  window.withProgress = (_: unknown, run: () => unknown) => {
    house.progress++;
    return run();
  };
  const drafts = registerLocalDrafts(
    { subscriptions: [] } as any,
    {
      onDraftChange: (fn: unknown) => (view.changed = fn),
      localChanges: async (known: typeof state.known) => {
        state.reads++;
        state.known = known;
        return { found: state.found, unreadable: state.unreadable };
      },
      lookup: () =>
        state.gone
          ? undefined
          : {
              home: entry.home,
              key: state.key,
              kind: entry.ref.kind,
              ref: entry.ref,
            },
      reopenLocal: async () => doc,
    } as any,
    () => house.remote,
    {
      open: async () => {
        house.asked++;
        if (checkError) throw Object.assign(new Error(), { code: checkError });
        return {
          ownership: "managed",
          config: {},
          key: entry.key,
          revision: house.revision,
        };
      },
    },
    { away: () => house.away, keptInBrowser },
  );
  await tick();
  assert.deepEqual(view.badge, {
    value: 1,
    tooltip: "1 draft is not in Home Assistant yet",
  });
  assert.equal(state.reads, 1);
  assert.ok(!("message" in view), "A hidden list has nobody to talk to");
  view.visible = true;
  view.visibility({ visible: true });
  await tick();
  const root = view.provider.getChildren()[0];
  const row = view.provider.getChildren(root)[0];
  const item = view.provider.getTreeItem(row);
  function shown() {
    const [group] = view.provider.getChildren();
    const [row] = view.provider.getChildren(group);
    return view.provider.getTreeItem(row);
  }
  return {
    row,
    item,
    view,
    house,
    drafts,
    shown,
    calls,
    state,
    command: (name: string, ...args: unknown[]) =>
      handlers.get("spook." + name)(...args),
  };
}

test("open, compare and discard use the selected document and existing command guards", async () => {
  const { row, item, calls, state, command } = await host();
  assert.equal(item.label, "Greeting");
  assert.equal(
    item.accessibilityInformation.label,
    "Greeting, script.greet, Unsaved changes, Script",
  );
  assert.equal(item.contextValue, "spook.changedLocal.connected");
  assert.ok(!JSON.stringify(item).includes("private-key"));
  await command("reopenLocal", ...item.command.arguments);
  await command("compareLocalDraft", row);
  await command("discardLocalDraft", row);
  assert.equal(state.opened, 3);
  assert.deepEqual(calls, [
    ["spook.compareDocument", "spook://test"],
    ["spook.revertLocal", "spook://test"],
  ]);
});
test("a tab that closes makes Spook read only its own draft again", async (t) => {
  const { view, state, house, row } = await host();
  const { entry } = row;
  const uri = { scheme: "spook", toString: () => "spook://test" };
  const id = await identity(entry.home, entry.ref.kind, entry.key);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // Making the ID of a draft takes a real moment, and then Spook reads.
  const known = async () => {
    const { reads } = state;
    while (state.reads === reads) {
      await tick();
      t.mock.timers.tick(200);
    }
    await tick();
    return [...state.known.keys()];
  };

  view.changed(uri);
  await known();
  for (const key of [id, "another", "clean"]) state.known.set(key, null);
  view.closed({ uri });
  assert.deepEqual(await known(), ["another", "clean"]);

  // A save can end after its tab closed. Which draft that was, nobody knows.
  state.gone = true;
  view.changed(uri);
  assert.deepEqual(await known(), []);
  state.known.set("another", null);
  view.changed(uri);
  assert.deepEqual(await known(), []);
  assert.equal(house.asked, 0);
});

test("the badge counts the drafts while the view is hidden", async () => {
  const { view, state, command } = await host();
  const [entry] = state.found;
  view.visible = false;
  view.visibility({ visible: false });
  state.found = [entry, { ...entry, id: "other", key: "other" }];
  await command("refreshLocalChanges");
  await tick();
  assert.deepEqual(view.badge, {
    value: 2,
    tooltip: "2 drafts are not in Home Assistant yet",
  });
  // Nobody knows how many there are when the drafts could not be read.
  state.found = [];
  state.unreadable = 2;
  await command("refreshLocalChanges");
  await tick();
  assert.equal(view.badge.value, 2);
  state.unreadable = 0;
  await command("refreshLocalChanges");
  await tick();
  assert.equal(view.badge, undefined);
});

test("looking at a draft opens a preview, and selecting it again keeps the tab", async () => {
  const { row, item, state, command } = await host();
  const [handle] = item.command.arguments;
  await command("reopenLocal", handle);
  await command("reopenLocal", handle);
  await command("compareLocalDraft", row);
  assert.deepEqual(state.previews, [true, false, false]);
});

test("announce draft identities once and keep private recovery keys out of spoken statuses", async () => {
  const dashboard = await host({
    ref: { kind: "dashboard", id: "hall-overview" },
    name: "Hall",
    dirty: false,
    hasOriginal: false,
  });
  assert.equal(
    dashboard.item.accessibilityInformation.label,
    "Hall, hall-overview, Kept as a draft, Dashboard, No local original",
  );
  const unnamed = await host({ name: undefined });
  assert.equal(
    unnamed.item.accessibilityInformation.label,
    "script.greet, Unsaved changes, Script",
  );
  for (const id of [
    "private-key",
    "digest",
    "!secret token",
    "https://private/",
  ]) {
    const { item } = await host({ ref: { kind: "script", id } });
    assert.equal(
      item.accessibilityInformation.label,
      "Greeting, Unsaved changes, Script",
    );
  }
});

test("ignore forged and replaced selections, and drafts that are gone", async () => {
  const { row, item, calls, state, command } = await host();
  await command("discardLocalDraft", { ...row });
  state.key = "other";
  await command("compareLocalDraft", row);
  await tick();
  state.key = row.entry.key;
  state.found = [];
  await command("refreshLocalChanges");
  await tick();
  await command("compareLocalDraft", row);
  await command("reopenLocal", ...item.command.arguments);
  assert.equal(state.opened, 0);
  assert.deepEqual(calls, []);
});

test("a selection still counts when the list was made again in the meantime", async () => {
  const { row, item, calls, state, command } = await host();
  state.found = [{ ...row.entry }];
  await command("refreshLocalChanges");
  await tick();
  await command("compareLocalDraft", row);
  await command("reopenLocal", ...item.command.arguments);
  assert.equal(state.opened, 2);
  assert.deepEqual(calls, [["spook.compareDocument", "spook://test"]]);
});

test("a menu that is open keeps its row while the list says something new", async () => {
  const { row, item, view, house, shown, command } = await host();
  const list = view.provider.onDidChangeTreeData;
  assert.match(item.contextValue, /connected$/);

  await command("checkDraftRevisions");
  await tick();
  assert.deepEqual(list.last, [row], "Only the row is drawn again");
  assert.equal(list.last[0], row);
  assert.match(shown().description, /^Changed in Home Assistant/);

  // Another list has other rows, and so does another connection.
  house.remote = undefined;
  await command("refreshLocalChanges");
  await tick();
  assert.equal(list.last, undefined);
  assert.doesNotMatch(shown().contextValue, /connected|conflict/);
});

test("an explicit check refreshes the list without opening or writing, and resolves only on request", async () => {
  const { view, state, command, calls } = await host();
  await command("checkDraftRevisions");
  await tick();
  assert.equal(state.opened, 0);
  assert.deepEqual(calls, []);
  const root = view.provider.getChildren()[0];
  const row = view.provider.getChildren(root)[0];
  const item = view.provider.getTreeItem(row);
  assert.equal(item.contextValue, "spook.changedLocal.conflict");
  assert.match(item.description, /Changed in Home Assistant/);
  assert.equal(
    view.provider.getTreeItem(root).accessibilityInformation.label,
    "kitchen.example, Connected, 1 local draft",
  );
  assert.match(
    item.accessibilityInformation.label,
    /^Greeting, script.greet, Changed in Home Assistant, Unsaved changes, Script, Spook last asked the home at /,
  );
  await command("compareLocalDraft", row);
  await command("resolveLocalDraft", row);
  assert.deepEqual(calls, [
    ["spook.compareDocument", "spook://test"],
    ["spook.resolveChanges", "spook://test"],
  ]);
});

test("replaced and inaccessible originals allow local comparison and duplication but no resolution", async () => {
  for (const accessIssue of ["replaced", "inaccessible"] as const) {
    for (const hasOriginal of [true, false]) {
      const { item, row, calls, state, command } = await host({
        accessIssue,
        hasOriginal,
      });
      assert.equal(
        item.contextValue,
        hasOriginal ? "spook.changedLocal" : "spook.recoveredLocal",
      );
      await command("resolveLocalDraft", row);
      assert.equal(state.opened, 0);
      await command("compareLocalDraft", row);
      await command("duplicateLocalDraft", row);
      assert.deepEqual(calls, [
        ["spook.compareDocument", "spook://test"],
        ["spook.duplicateDocument", "spook://test"],
      ]);
    }
  }
});

test("duplicate rejects provisional drafts, forged selections and changed document keys", async () => {
  const fresh = await host({ key: "new:pending" });
  await fresh.command("duplicateLocalDraft", fresh.row);
  assert.equal(fresh.state.opened, 0);
  assert.deepEqual(fresh.calls, []);
  const { row, calls, state, command } = await host();
  await command("duplicateLocalDraft", { ...row });
  state.key = "replacement";
  await command("duplicateLocalDraft", row);
  assert.equal(state.opened, 0);
  assert.deepEqual(calls, []);
});

test("an explicit revision check never prevents duplicating an existing draft", async () => {
  for (const code of [undefined, "timeout", "not_found", "document_replaced"]) {
    const { view, command, calls } = await host({ hasOriginal: false }, code);
    await command("checkDraftRevisions");
    await tick();
    const [root] = view.provider.getChildren();
    const [row] = view.provider.getChildren(root);
    await command("duplicateLocalDraft", row);
    assert.deepEqual(calls, [["spook.duplicateDocument", "spook://test"]]);
  }
});

test("rows somebody can see are asked about once, without progress or focus", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { view, house, shown, calls, command, drafts } = await host(
    {},
    undefined,
    { starting: false },
  );
  await tick();
  assert.equal(house.asked, 1);
  assert.equal(house.progress, 0);
  assert.deepEqual(calls, []);
  assert.match(shown().description, /^Changed in Home Assistant/);

  // Looking again, or reading the drafts again, is not a reason to ask again.
  view.visibility({ visible: true });
  await command("refreshLocalChanges");
  view.focus({ focused: true });
  await tick();
  assert.equal(house.asked, 1);

  // Another item changing says nothing about this one.
  drafts.incoming("automation_reloaded", {});
  drafts.incoming("service_registered", {
    data: { domain: "script", service: "other" },
  });
  t.mock.timers.tick(250);
  await tick();
  assert.equal(house.asked, 1);

  house.revision = "one";
  drafts.incoming("service_registered", {
    data: { domain: "script", service: "private-key" },
  });
  t.mock.timers.tick(250);
  await tick();
  assert.equal(house.asked, 2);
  assert.match(shown().description, /^Original unchanged/);
});

test("nobody is asked about drafts that nobody can see", async () => {
  const { view, house, command, drafts } = await host();
  assert.equal(house.asked, 0, "The home is still starting");
  const [group] = view.provider.getChildren();
  view.collapse({ element: group });
  house.remote.starting = false;
  drafts.refresh();
  await tick();
  assert.equal(house.asked, 0);

  view.visible = false;
  view.expand({ element: group });
  await command("refreshLocalChanges");
  await tick();
  assert.equal(house.asked, 0);

  view.visible = true;
  view.visibility({ visible: true });
  await tick();
  assert.equal(house.asked, 1);
});

test("a home that does not answer leaves the rows as they were", async () => {
  const { house, shown, command } = await host({}, "timeout", {
    starting: false,
  });
  await tick();
  assert.equal(house.asked, 1);
  assert.equal(shown().description, "Unsaved changes · Script");

  // Somebody who asks does get to hear that it did not work.
  await command("checkDraftRevisions");
  await tick();
  assert.match(shown().description, /^Check unavailable/);
});

test("answers survive a lost connection with their time, and go with the home", async () => {
  const { house, shown, drafts } = await host({}, undefined, {
    starting: false,
  });
  await tick();
  const { remote } = house;
  house.remote = undefined;
  house.away = { home: remote.home, name: "Kitchen", state: "reconnecting" };
  drafts.refresh();
  await tick();
  assert.equal(shown().description, "Unsaved changes · Script");
  assert.match(shown().tooltip, /The answer was: Changed in Home Assistant\./);

  // The same home is asked once more after it came back.
  house.remote = { ...remote };
  house.away = undefined;
  house.revision = "one";
  drafts.refresh();
  await tick();
  await tick();
  assert.equal(house.asked, 2);
  assert.match(shown().description, /^Original unchanged/);

  house.remote = undefined;
  drafts.refresh();
  await tick();
  assert.doesNotMatch(shown().tooltip, /last asked/);
});

test("say that drafts live in this browser only when that is true and there are any", async () => {
  const kept = await host({}, undefined, {
    starting: true,
    keptInBrowser: true,
  });
  assert.equal(
    kept.view.message,
    "These drafts are kept in this browser. Save them before you reinstall or update the app.",
  );
  kept.state.found = [];
  await kept.command("refreshLocalChanges");
  await tick();
  assert.equal(kept.view.message, "No local drafts in this workspace.");

  const elsewhere = await host();
  assert.equal(elsewhere.view.message, undefined);
});
