import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import { Draft, type EditorAPI } from "../../../src/editor/drafts/draft.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const StatusBarAlignment={Left:1};
  export const commands={executeCommand(){}};
  export const status={show(){this.visible=true},hide(){this.visible=false}};
  export const window={
    createStatusBarItem:()=>status,visibleTextEditors:[],
    onDidChangeActiveTextEditor(){},onDidChangeVisibleTextEditors(){},onDidChangeWindowState(){},
  };
  export const workspace={
    textDocuments:[], fs:{isWritableFileSystem:()=>true},
    onDidCloseTextDocument(fn){this.close=fn},
    onDidSaveTextDocument(fn){this.save=fn},
    onDidChangeTextDocument(fn){this.change=fn}
  };
`);
const { commands, window, status, workspace } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { documentSync } =
  await import("../../../src/editor/drafts/document-sync.ts");
hooks.deregister();

function connected(
  home: string,
  capabilities = ["automation", "script", "dashboard"].flatMap((kind) =>
    ["open", "save", "create"].map((action) => kind + "." + action),
  ),
) {
  return { home, client: { result: { capabilities } } } as Remote;
}

test("menus know whether the draft in the editor has a previous revision", (t) => {
  const contexts: unknown[][] = [];
  const { executeCommand } = commands;
  commands.executeCommand = (...args: unknown[]) => contexts.push(args);
  t.after(() => {
    commands.executeCommand = executeCommand;
    window.activeTextEditor = undefined;
  });
  const draft = { hasPrevious: false, kind: "automation" };
  const sync = documentSync(
    { subscriptions: [] } as unknown as ExtensionContext,
    {} as EditorAPI,
    () => draft as Draft,
    () => {},
    () => {},
  );
  const shown = () => {
    sync.display();
    return contexts.splice(0);
  };

  window.activeTextEditor = { document: { uri: {}, isClosed: false } };
  assert.deepEqual(shown(), []);
  draft.hasPrevious = true;
  assert.deepEqual(shown(), [["setContext", "spook.previousRevision", true]]);
  assert.deepEqual(shown(), []);
  window.activeTextEditor = undefined;
  assert.deepEqual(shown(), [["setContext", "spook.previousRevision", false]]);
});

test("a new draft offers creation only on its own home, even after a local save", () => {
  const home = "https://home.example/";
  const document = { uri: {}, isDirty: false };
  window.activeTextEditor = { document };
  const draft = new Draft(
    home,
    { kind: "automation", id: "New automation" },
    { key: "new:private", snapshot: { text: "alias: Hall\n", revision: "" } },
  );
  const sync = documentSync(
    { subscriptions: [] } as unknown as ExtensionContext,
    {} as EditorAPI,
    () => draft,
    () => {},
    () => {},
  );
  sync.changeHome({ home: "https://other.example/" } as Remote);
  assert.equal(status.command, "spook.connect");
  assert.match(status.tooltip, /home\.example/);
  sync.changeHome(connected(home));
  for (const dirty of [true, false]) {
    document.isDirty = dirty;
    sync.display();
    assert.equal(status.visible, true);
    assert.match(status.text, /Save to create automation/);
    assert.equal(status.command, "spook.saveDocument");
  }
  sync.changeHome(connected(home, ["automation.open", "automation.save"]));
  assert.equal(status.command, undefined);
  assert.match(status.text, /Save unavailable/);
  draft.revision = "creating";
  sync.display();
  assert.equal(status.command, undefined);
  assert.match(status.text, /unconfirmed/);
  assert.match(status.tooltip, /Check home\.example/);
  sync.changeHome();
  assert.equal(status.command, undefined);
  assert.doesNotMatch(status.tooltip, /new:private/);
  window.activeTextEditor = undefined;
  sync.display();
  assert.equal(status.visible, false);
});

test("new drafts show the selected category before creation, even while disconnected", () => {
  const home = "https://home.example/";
  window.activeTextEditor = { document: { uri: {}, isDirty: true } };
  function draft(name?: string) {
    return new Draft(
      home,
      { kind: "script", id: "New script" },
      {
        key: "new:private",
        snapshot: {
          text: "alias: Hall\n",
          revision: "",
          pendingCategory: name ? { id: "internal-id", name } : undefined,
        },
      },
    );
  }
  let active = draft("Hallway");
  const sync = documentSync(
    { subscriptions: [] } as unknown as ExtensionContext,
    {} as EditorAPI,
    () => active,
    () => {},
    () => {},
  );
  sync.changeHome();
  assert.match(status.text, /Connect to create script · Hallway/);
  assert.match(status.tooltip, /“Hallway”/);
  assert.doesNotMatch(status.tooltip, /internal-id/);
  sync.changeHome(connected(home));
  assert.match(status.text, /Save to create script · Hallway/);
  assert.match(status.tooltip, /“Hallway”/);
  active = draft("Lighting around the kitchen island");
  sync.display();
  assert.match(status.text, /Lighting.*…$/);
  assert.match(status.tooltip, /“Lighting around the kitchen island”/);
  active.revision = "creating";
  sync.display();
  assert.doesNotMatch(status.text, /Lighting/);
  assert.doesNotMatch(status.tooltip, /Lighting/);
  active = draft();
  sync.display();
  assert.equal(status.text, "$(cloud-upload) Save to create script");
  assert.doesNotMatch(status.tooltip, /category/);
  window.activeTextEditor = undefined;
});

test("dirty managed drafts offer publishing only on their own home", () => {
  const home = "https://home.example:8123/";
  const draft = new Draft(
    home,
    { kind: "script", id: "script.hall" },
    {
      key: "hall",
      revision: "v1",
      ownership: "managed",
      config: { sequence: [] },
    },
  );
  const document = { uri: {}, isDirty: true, getText: () => "sequence: []\n" };
  window.activeTextEditor = { document };
  const sync = documentSync(
    { subscriptions: [] } as unknown as ExtensionContext,
    {} as EditorAPI,
    (uri) => (uri === document.uri ? draft : undefined),
    () => {},
    () => {},
  );
  for (const remote of [
    undefined,
    { home: "https://other.example/" } as Remote,
  ]) {
    sync.changeHome(remote);
    assert.equal(status.command, "spook.connect");
    assert.match(status.tooltip, /Connect to home\.example:8123/);
    assert.match(status.tooltip, /Auto Save keeps your edits local/);
  }
  sync.changeHome(connected(home));
  assert.equal(status.visible, true);
  assert.equal(status.text, "$(cloud-upload) Save to Home Assistant");
  assert.equal(
    status.accessibilityInformation.label,
    "Save to Home Assistant publishes this script to home.example:8123. Auto Save keeps your edits local.",
  );
  assert.equal(status.command, "spook.saveDocument");
  assert.match(status.tooltip, /publishes this script to home\.example:8123/);
  assert.match(status.tooltip, /Auto Save keeps your edits local/);
  for (const capabilities of [["script.open"], ["script.save"]]) {
    sync.changeHome(connected(home, capabilities));
    assert.equal(status.command, undefined);
    assert.match(status.text, /Save unavailable/);
    assert.match(status.tooltip, /Update Spook on home\.example:8123/);
  }
  workspace.fs.isWritableFileSystem = () => false;
  try {
    sync.changeHome(connected(home));
    assert.equal(status.command, undefined);
    assert.match(status.tooltip, /read-only/);
  } finally {
    workspace.fs.isWritableFileSystem = () => true;
  }
  sync.display();
  assert.equal(status.command, "spook.saveDocument");
  draft.busy = true;
  sync.display();
  assert.equal(status.visible, false);
  draft.busy = false;
  window.activeTextEditor = { document: { ...document, uri: {} } };
  sync.display();
  assert.equal(status.visible, false);
  window.activeTextEditor = undefined;
});

test("only current access failures offer recovery, preserving local edits", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const home = "https://home.example/";
  const item = {
    key: "123",
    revision: "v1",
    ownership: "managed" as const,
    config: { alias: "Hall" },
  };
  const draft = new Draft(
    home,
    { kind: "automation", id: "automation.hall" },
    item,
  );
  const document = { uri: {}, isDirty: true, getText: () => "alias: Edited\n" };
  window.activeTextEditor = { document };
  window.visibleTextEditors = [window.activeTextEditor];
  workspace.textDocuments = [document];
  const pending: {
    resolve: (value: typeof item) => void;
    reject: (reason: unknown) => void;
  }[] = [];
  let stopped = 0;
  let updates = 0;
  const sync = documentSync(
    { subscriptions: [] } as unknown as ExtensionContext,
    {
      open() {
        return new Promise<typeof item>((resolve, reject) =>
          pending.push({ resolve, reject }),
        );
      },
    } as unknown as EditorAPI,
    () => draft,
    () => assert.fail("local text was overwritten"),
    () => stopped++,
    () => updates++,
  );
  function read() {
    sync.refresh("entity_registry_updated", {
      data: { entity_id: draft.ref.id },
    });
    t.mock.timers.tick(250);
    return pending.shift()!;
  }
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  sync.changeHome(connected(home));
  const late = read();
  read().reject({ code: "timeout" });
  late.reject({ code: "not_editable" });
  await settle();
  assert.equal(stopped, 0);
  assert.equal(status.command, "spook.saveDocument");
  draft.receive({ ...item, revision: "v2" }, document.getText(), true);
  assert.ok(draft.conflict);
  sync.display();
  assert.equal(status.command, "spook.resolveChanges");
  assert.match(
    status.accessibilityInformation.label,
    /^Changed in Home Assistant, Your edits are still local/,
  );
  read().reject({ code: "not_editable" });
  await settle();
  assert.equal(status.command, "spook.duplicateDocument");
  assert.match(status.text, /No longer editable/);
  assert.equal(draft.conflict, false);
  read().resolve({ ...item, key: "another" });
  await settle();
  assert.match(status.text, /Replaced/);
  assert.equal(draft.key, "123");
  assert.equal(stopped, 2);
  read().resolve(item);
  await settle();
  assert.equal(updates, 3);
  assert.equal(status.command, "spook.saveDocument");
  const old = read();
  sync.changeHome();
  old.reject({ code: "not_found" });
  await settle();
  assert.equal(draft.accessIssue, undefined);
  window.visibleTextEditors = [];
  window.activeTextEditor = undefined;
  workspace.textDocuments = [];
});

test("offer the saved dashboard only while clean and connected to its own home", () => {
  const home = "https://home.example/";
  const ref = { kind: "dashboard" as const, id: "room-board" };
  const item = {
    key: ref.id,
    revision: "v1",
    ownership: "managed" as const,
    config: { views: [] },
  };
  let draft = new Draft(home, ref, item);
  const document = {
    uri: {},
    isDirty: false,
    isClosed: false,
    getText: () => draft.text,
  };
  window.activeTextEditor = { document };
  const sync = documentSync(
    { subscriptions: [] } as unknown as ExtensionContext,
    {} as EditorAPI,
    () => draft,
    () => {},
    () => {},
  );
  function hidden() {
    assert.equal(status.visible, false);
    assert.equal(status.command, undefined);
  }
  sync.changeHome();
  hidden();
  sync.changeHome({ home: "https://other.example/" } as Remote);
  hidden();
  sync.changeHome(connected(home));
  assert.equal(status.visible, true);
  assert.equal(status.text, "$(browser) View Saved Dashboard");
  assert.equal(status.command, "spook.viewDashboard");
  assert.match(status.tooltip, /view at the cursor.*saved dashboard/);

  document.isDirty = true;
  workspace.change({ document, contentChanges: [{}] });
  assert.equal(status.command, "spook.saveDocument");
  assert.match(status.tooltip, /publishes this dashboard/);
  draft.text = "views: [{title: Lounge}]\n";
  document.isDirty = false;
  workspace.save(document);
  assert.equal(status.text, "$(edit) Local draft");
  assert.equal(status.command, "spook.compareDocument");
  const saved = {
    ...item,
    revision: "v2",
    config: { views: [{ title: "Lounge" }] },
  };
  draft.reset(saved, draft.text);
  sync.display();
  assert.equal(status.command, "spook.viewDashboard");

  draft.receive(item, draft.text, false);
  sync.display();
  hidden();
  draft.receive(item, draft.text, true);
  sync.display();
  assert.equal(status.command, "spook.resolveChanges");
  draft.markUnavailable("inaccessible");
  sync.display();
  assert.equal(status.command, "spook.duplicateDocument");
  draft = new Draft(home, ref, {
    key: "new:room",
    snapshot: { revision: "", text: draft.text },
  });
  sync.display();
  assert.equal(status.command, "spook.saveDocument");
  draft = new Draft(home, ref, item);
  sync.display();
  assert.equal(status.command, "spook.viewDashboard");
  document.isClosed = true;
  workspace.close(document);
  hidden();
  window.activeTextEditor = undefined;
});

test("incoming changes retire the matching undo snapshot even when the YAML is identical", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const home = "https://home.example/";
  const item = {
    key: "123",
    revision: "v1",
    ownership: "managed" as const,
    config: { alias: "Hall" },
  };
  const ref = { kind: "automation" as const, id: "automation.hall" };
  const text = new Draft(home, ref, item).text;
  const snapshot = {
    text,
    base: text,
    revision: "v1",
    previous: { text: "alias: Old\n", revision: "v0" },
  };
  const draft = new Draft(home, ref, item, snapshot);
  const document = { uri: {}, isDirty: false, getText: () => text };
  window.visibleTextEditors = [{ document }];
  t.after(() => {
    window.visibleTextEditors = [];
  });
  const retired: unknown[] = [];
  const sync = documentSync(
    { subscriptions: [] } as unknown as ExtensionContext,
    { open: async () => ({ ...item, revision: "v2" }) } as unknown as EditorAPI,
    () => draft,
    () => assert.fail("no text change"),
    () => {},
    undefined,
    (_uri, _draft, saved) => retired.push(saved),
  );
  sync.changeHome(connected(home));
  t.mock.timers.tick(250);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(retired, [snapshot]);
  assert.equal(draft.recovery, undefined);
});
