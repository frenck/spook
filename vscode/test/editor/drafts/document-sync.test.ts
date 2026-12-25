import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";

import type { ExtensionContext, TextDocument } from "vscode";

import { knowSavedHomes } from "../../../src/connection/home-name.ts";
import type { Remote } from "../../../src/connection/session.ts";
import {
  Draft,
  type EditorAPI,
  type ManagedDocument,
} from "../../../src/editor/drafts/draft.ts";
import type { Written } from "../../../src/editor/drafts/written.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const StatusBarAlignment={Left:1};
  export const commands={executeCommand(){}};
  export const status={show(){this.visible=true},hide(){this.visible=false}};
  export const window={
    createStatusBarItem:()=>status,visibleTextEditors:[],setStatusBarMessage(){},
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
  return {
    home,
    address: home,
    name: "My Home",
    client: { result: { capabilities } },
  } as Remote;
}
const noChange = () => assert.fail("nobody asked what changed");

// Before the others: what they register keeps following names too.
test("where a draft is saved follows the name of the home", (t) => {
  const home = "https://home.example/";
  t.after(() => {
    knowSavedHomes([]);
    window.activeTextEditor = undefined;
  });
  window.activeTextEditor = { document: { uri: {}, isDirty: true } };
  const draft = new Draft(
    home,
    { kind: "automation", id: "New automation" },
    { key: "new:private", snapshot: { text: "alias: Hall\n", revision: "" } },
  );
  const sync = documentSync(
    { subscriptions: [] } as unknown as ExtensionContext,
    {
      api: {} as EditorAPI,
      lookup: () => draft,
      changed: () => {},
      stopInspection: () => {},
      showChange: noChange,
    },
  );
  sync.changeHome(connected(home));
  assert.equal(status.text, "$(cloud-upload) Save to My Home");
  knowSavedHomes([
    { home, name: "My Home" },
    { home: "https://second.example/", name: "My Home" },
  ]);
  assert.equal(status.text, "$(cloud-upload) Save to My Home (home.example)");
  knowSavedHomes([{ home, chosenName: "$(trash) Cabin" }]);
  assert.doesNotMatch(status.text, /\$\(trash/);
  assert.match(status.text, /Cabin$/);
});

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
    {
      api: {} as EditorAPI,
      lookup: () => draft as Draft,
      changed: () => {},
      stopInspection: () => {},
      showChange: noChange,
    },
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
    {
      api: {} as EditorAPI,
      lookup: () => draft,
      changed: () => {},
      stopInspection: () => {},
      showChange: noChange,
    },
  );
  sync.changeHome({ home: "https://other.example/" } as Remote);
  assert.equal(status.command, "spook.connect");
  assert.match(status.tooltip, /home\.example/);
  sync.changeHome(connected(home));
  for (const dirty of [true, false]) {
    document.isDirty = dirty;
    sync.display();
    assert.equal(status.visible, true);
    assert.equal(status.text, "$(cloud-upload) Save to My Home");
    assert.match(status.tooltip, /not in My Home yet/);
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
    {
      api: {} as EditorAPI,
      lookup: () => active,
      changed: () => {},
      stopInspection: () => {},
      showChange: noChange,
    },
  );
  sync.changeHome();
  assert.match(status.text, /Connect to save · Hallway/);
  assert.match(status.tooltip, /“Hallway”/);
  assert.doesNotMatch(status.tooltip, /internal-id/);
  sync.changeHome(connected(home));
  assert.match(status.text, /Save to My Home · Hallway/);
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
  assert.equal(status.text, "$(cloud-upload) Save to My Home");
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
    {
      api: {} as EditorAPI,
      lookup: (uri) => (uri === document.uri ? draft : undefined),
      changed: () => {},
      stopInspection: () => {},
      showChange: noChange,
    },
  );
  for (const remote of [
    undefined,
    { home: "https://other.example/" } as Remote,
  ]) {
    sync.changeHome(remote);
    assert.equal(status.command, "spook.connect");
    assert.match(status.tooltip, /Connect to home\.example:8123/);
    assert.match(status.tooltip, /not in Home Assistant yet/);
  }
  sync.changeHome(connected(home));
  assert.equal(status.visible, true);
  assert.equal(status.text, "$(cloud-upload) Save to My Home");
  assert.equal(
    status.accessibilityInformation.label,
    "Save to My Home, Your edits are not in My Home yet. Auto Save only keeps them as a draft.",
  );
  assert.equal(status.command, "spook.saveDocument");
  for (const capabilities of [["script.open"], ["script.save"]]) {
    sync.changeHome(connected(home, capabilities));
    assert.equal(status.command, undefined);
    assert.match(status.text, /Save unavailable/);
    assert.match(
      status.tooltip,
      /needs a newer Spook in Home Assistant: editing items/,
    );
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
  // Until the home answers, the edits are not there.
  draft.busy = true;
  sync.display();
  assert.equal(status.text, "$(cloud-upload) Save to My Home");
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
      api: {
        open() {
          return new Promise<typeof item>((resolve, reject) =>
            pending.push({ resolve, reject }),
          );
        },
      } as unknown as EditorAPI,
      lookup: () => draft,
      changed: () => assert.fail("local text was overwritten"),
      stopInspection: () => stopped++,
      showChange: noChange,
      conflictChanged: () => updates++,
    },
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
  draft.receive(
    { ...item, revision: "v2", config: { alias: "Attic" } },
    document.getText(),
    true,
  );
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
    {
      api: {} as EditorAPI,
      lookup: () => draft,
      changed: () => {},
      stopInspection: () => {},
      showChange: noChange,
    },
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
  draft.text = "views: [{title: Lounge}]\n";
  document.isDirty = false;
  workspace.save(document);
  // Auto Save made it a draft. It is still not in the home.
  assert.equal(status.text, "$(cloud-upload) Save to My Home");
  assert.equal(status.command, "spook.saveDocument");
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
    {
      api: {
        open: async () => ({ ...item, revision: "v2" }),
      } as unknown as EditorAPI,
      lookup: () => draft,
      changed: () => assert.fail("no text change"),
      stopInspection: () => {},
      showChange: noChange,
      retirePrevious: (_uri, _draft, saved) => retired.push(saved),
    },
  );
  sync.changeHome(connected(home));
  t.mock.timers.tick(250);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(retired, [snapshot]);
  assert.equal(draft.recovery, undefined);
});

// A document that is open here, and a home where somebody else saves it.
function shared(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const home = "https://home.example/";
  const saved: ManagedDocument = {
    key: "movie",
    revision: "v1",
    ownership: "managed",
    config: { name: "Movie night" },
  };
  let error: unknown;
  const draft = new Draft(
    home,
    { kind: "scene", id: "scene.movie" },
    { ...saved },
  );
  const document = {
    uri: {},
    isDirty: false,
    isClosed: false,
    text: draft.text,
    getText() {
      return this.text;
    },
  };
  window.activeTextEditor = { document };
  window.visibleTextEditors = [window.activeTextEditor];
  t.after(() => {
    window.activeTextEditor = undefined;
    window.visibleTextEditors = [];
  });
  const compared: (string | undefined)[] = [];
  const gone: unknown[] = [];
  const sync = documentSync(
    { subscriptions: [] } as unknown as ExtensionContext,
    {
      api: {
        async open() {
          if (error) throw error;
          return { ...saved };
        },
      } as unknown as EditorAPI,
      lookup: () => draft,
      changed: () => {
        // VS Code reads the new text of an editor without edits.
        document.text = draft.fileText;
        workspace.change({ document, contentChanges: [{}] });
      },
      stopInspection: () => {},
      showChange: async (_doc, _draft, { text }) => {
        compared.push(text);
      },
      gone: (_draft, issue, justNow) => gone.push([issue, justNow]),
    },
  );
  const remote = connected(home, ["scene.open", "scene.save"]);
  async function check() {
    t.mock.timers.tick(250);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  async function store(name: string, revision: string, written?: Written) {
    saved.config = { name };
    saved.revision = revision;
    saved.written = written;
    sync.refresh("scene_reloaded", {});
    await check();
  }
  function type(text: string) {
    document.text = text;
    document.isDirty = true;
    workspace.change({ document, contentChanges: [{}] });
  }
  const look = async () => {
    await sync.seeChange(document as unknown as TextDocument, draft);
    sync.display();
  };
  sync.changeHome(remote);
  return {
    sync,
    remote,
    draft,
    document,
    saved,
    compared,
    gone,
    check,
    store,
    type,
    look,
    fail(code?: string) {
      error = code && Object.assign(new Error(code), { code });
    },
  };
}

test("a tab without edits says that somebody else changed it, until somebody looks", async (t) => {
  const { sync, draft, document, compared, check, store, look } = shared(t);
  await check();
  assert.equal(status.visible, false);

  await store("Film night", "v2");
  assert.equal(document.text, "name: Film night\n");
  assert.equal(draft.revision, "v2");
  assert.equal(
    status.text,
    "$(compare-changes) Changed in Home Assistant just now · See What",
  );
  assert.equal(status.command, "spook.seeChange");
  assert.match(status.accessibilityInformation.label, /just now, See What/);

  t.mock.timers.tick(60_000);
  assert.equal(
    status.text,
    "$(compare-changes) Changed in Home Assistant · See What",
  );

  // Both changes show, because nobody saw the first one.
  await store("Quiz night", "v3");
  assert.match(status.text, /just now/);
  sync.changeHome();
  assert.match(status.text, /See What/);

  await look();
  assert.deepEqual(compared, ["name: Movie night\n"]);
  assert.equal(status.visible, false);
});

test("the status bar says that an AI agent did it, only when all of it is", async (t) => {
  const { check, store, look } = shared(t);
  await check();
  await store("Film night", "v2", { by: "agent", since: ["v1"] });
  assert.equal(
    status.text,
    "$(compare-changes) Changed by an AI agent just now · See What",
  );
  assert.match(
    status.accessibilityInformation.label,
    /^Changed by an AI agent/,
  );

  t.mock.timers.tick(60_000);
  assert.equal(
    status.text,
    "$(compare-changes) Changed by an AI agent · See What",
  );

  // The browser came after it, and the agent after that. Nobody looked yet, so
  // what shows is all of that together.
  await store("Quiz night", "v4", { by: "agent", since: ["v3"] });
  assert.match(status.text, /Changed in Home Assistant just now/);

  // Somebody who has seen it only gets to see what the agent did.
  await look();
  await store("Game night", "v5", { by: "agent", since: ["v4", "v3"] });
  assert.match(status.text, /Changed by an AI agent just now/);

  // Another window of VS Code is no agent.
  await store("Dance night", "v6", { by: "vscode", since: ["v5"] });
  assert.match(status.text, /Changed in Home Assistant just now/);
});

test("an item that is gone is told, but not by a home that is starting", async (t) => {
  const { sync, remote, gone, check, fail } = shared(t);
  await check();
  remote.starting = true;
  fail("not_editable");
  sync.refresh("scene_reloaded", {});
  await check();
  assert.match(status.text, /No longer editable/);
  assert.deepEqual(gone, []);

  remote.starting = false;
  sync.refresh();
  await check();
  fail("document_replaced");
  sync.refresh("scene_reloaded", {});
  await check();
  assert.deepEqual(gone, [
    ["gone", false],
    ["replaced", true],
  ]);

  // Not being able to read it says nothing about the item.
  fail("timeout");
  sync.refresh("scene_reloaded", {});
  await check();
  assert.equal(gone.length, 2);
});

test("a change that is only found later is not called just now", async (t) => {
  const { sync, saved, check } = shared(t);
  await check();
  saved.config = { name: "Film night" };
  saved.revision = "v2";
  sync.refresh();
  await check();
  assert.equal(
    status.text,
    "$(compare-changes) Changed in Home Assistant · See What",
  );
});

test("a tab with edits first shows what changed, and then helps to resolve it", async (t) => {
  const { draft, document, compared, check, store, type, look } = shared(t);
  await check();
  type("name: Mine\n");
  assert.equal(status.command, "spook.saveDocument");

  await store("Film night", "v2");
  assert.ok(draft.conflict);
  assert.equal(document.text, "name: Mine\n");
  assert.match(status.text, /just now · See What/);
  assert.match(status.tooltip, /Your edits are still here/);

  await look();
  assert.deepEqual(compared, ["name: Movie night\n"]);
  assert.equal(status.text, "$(compare-changes) Changed in Home Assistant");
  assert.equal(status.command, "spook.resolveChanges");

  // Hearing about the same version again is not news.
  await store("Film night", "v2");
  assert.equal(status.command, "spook.resolveChanges");
});

test("your own save is never news, not even when its answer got lost", async (t) => {
  const { sync, draft, document, saved, check, store, type } = shared(t);
  await check();
  type("name: Mine\n");
  draft.text = document.text;
  document.isDirty = false;
  let lost = false;
  const api = {
    open: async () => ({ ...saved }),
    async save(...args: unknown[]) {
      saved.config = args[4] as typeof saved.config;
      saved.revision += "+";
      if (lost)
        throw Object.assign(new Error("lost"), { code: "uncertain_save" });
      return { revision: saved.revision, loaded: true, load_error: null };
    },
  } as unknown as EditorAPI;
  await draft.publish(api, document.text);
  await store("Mine", saved.revision);
  assert.equal(status.visible, false);

  lost = true;
  type("name: Again\n");
  draft.text = document.text;
  document.isDirty = false;
  await assert.rejects(draft.publish(api, document.text), /lost/);
  sync.display();
  assert.equal(status.text, "$(warning) Save unconfirmed");
  assert.doesNotMatch(status.tooltip, /not in/);
  sync.refresh("scene_reloaded", {});
  await check();
  assert.equal(draft.conflict, false);
  assert.equal(draft.unanswered, false);
  assert.equal(draft.snapshot, undefined);
  assert.equal(draft.revision, saved.revision);
  assert.equal(status.visible, false);
});

test("a change after your own save is compared with that save", async (t) => {
  const { draft, document, saved, compared, check, store, type, look } =
    shared(t);
  await check();
  await store("Film night", "v2");
  type("name: Mine\n");
  saved.config = { name: "Mine" };
  saved.revision = "v3";
  draft.reset(saved);
  document.isDirty = false;

  await store("Quiz night", "v4");
  await look();
  assert.deepEqual(compared, ["name: Mine\n"]);
});

// After a window reload, only the draft and its revision are left of a save.
test("edits that the home has already are no longer a draft", async (t) => {
  const { draft, document, saved, check, store, type } = shared(t);
  const settled: Draft[] = [];
  const sync = documentSync(
    { subscriptions: [] } as unknown as ExtensionContext,
    {
      api: { open: async () => ({ ...saved }) } as unknown as EditorAPI,
      lookup: () => draft,
      changed: () => assert.fail("the text is fine as it is"),
      stopInspection: () => {},
      showChange: noChange,
      unconfirmed: () => false,
      settled: async (_doc, item) => void settled.push(item),
    },
  );
  await check();
  type("# Mine\nname: Film night\n");
  draft.text = document.text;
  document.isDirty = false;
  await store("Something else", "v2");
  assert.ok(draft.conflict);

  sync.changeHome(connected(draft.home, ["scene.open", "scene.save"]));
  saved.config = { name: "Film night" };
  saved.revision = "v3";
  await check();
  assert.equal(draft.conflict, false);
  assert.equal(draft.snapshot, undefined);
  assert.equal(draft.revision, "v3");
  assert.equal(draft.text, document.text);
  assert.deepEqual(settled, [draft]);
  assert.equal(status.visible, false);
});

test("a lost save is looked up once, before anything calls it a change", async (t) => {
  const { draft, document, check, type } = shared(t);
  await check();
  type("name: Mine\n");
  draft.text = document.text;
  document.isDirty = false;
  let lost = true;
  let reads = 0;
  const sync = documentSync(
    { subscriptions: [] } as unknown as ExtensionContext,
    {
      api: {
        open: async () => {
          reads++;
          return {
            key: "movie",
            revision: "v2",
            ownership: "managed",
            config: { name: "Theirs" },
          };
        },
      } as unknown as EditorAPI,
      lookup: () => draft,
      changed: () => {},
      stopInspection: () => {},
      showChange: noChange,
      unconfirmed: () => lost,
    },
  );
  sync.display();
  assert.equal(status.text, "$(warning) Save unconfirmed");
  assert.equal(status.command, "spook.connect");
  sync.changeHome(connected(draft.home, ["scene.open", "scene.save"]));
  await check();
  assert.equal(reads, 0);
  assert.equal(status.command, undefined);

  lost = false;
  sync.refresh();
  await check();
  assert.equal(reads, 1);
  assert.match(status.text, /Changed in Home Assistant/);
});
