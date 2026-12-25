import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import type { ExtensionContext } from "vscode";
import type { Remote } from "../../../../src/connection/session.ts";
import {
  Draft,
  render,
  type DocumentRef,
  type EditorAPI,
  type ManagedDocument,
} from "../../../../src/editor/drafts/draft.ts";
import { memoryVersions } from "../../../../src/editor/drafts/history/memory-store.ts";
import type { Written } from "../../../../src/editor/drafts/written.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  const nothing=()=>({dispose(){}});
  export const StatusBarAlignment={Left:1};
  export const commands={executeCommand(){}};
  export class TabInputText { constructor(uri) { this.uri = uri; } }
  export const window={
    createStatusBarItem:()=>({show(){},hide(){}}),visibleTextEditors:[],setStatusBarMessage(){},
    onDidChangeActiveTextEditor:nothing,onDidChangeVisibleTextEditors:nothing,onDidChangeWindowState:nothing,
  };
  export const workspace={
    textDocuments:[], fs:{isWritableFileSystem:()=>true},
    onDidCloseTextDocument:nothing,onDidSaveTextDocument:nothing,
    onDidChangeTextDocument(fn){this.change=fn},
  };
`);
const { window, workspace, TabInputText } = await import(stub);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: stub, shortCircuit: true } : next(name, context),
});
const { documentSync } =
  await import("../../../../src/editor/drafts/document-sync.ts");
const { previousRevisions } =
  await import("../../../../src/editor/drafts/previous.ts");
const { versionKeeper } =
  await import("../../../../src/editor/drafts/history/keeper.ts");
hooks.deregister();

const home = "https://home.example/";

type Options = {
  ref?: DocumentRef;
  key?: string;
  config?: ManagedDocument["config"];
  lasting?: boolean;
  enabled?: boolean;
};

const events: Record<DocumentRef["kind"], string> = {
  automation: "automation_reloaded",
  script: "service_registered",
  scene: "scene_reloaded",
  dashboard: "lovelace_updated",
};

// One window of VS Code with a tab, and a home where anybody can write.
function open(
  t: TestContext,
  {
    ref = { kind: "automation", id: "automation.hall" },
    key = "hall",
    config = { alias: "One" },
    lasting = true,
    enabled = true,
  }: Options = {},
) {
  t.mock.timers.enable({
    apis: ["setTimeout", "Date"],
    now: 1_700_000_000_000,
  });
  let error: unknown;
  let saved: ManagedDocument = {
    key,
    revision: "v1",
    ownership: "managed",
    config,
  };
  const draft = new Draft(home, ref, saved);
  const uri = { scheme: "spook", toString: () => "spook://home/hall.yaml" };
  const document = {
    uri,
    isDirty: false,
    isClosed: false,
    text: draft.text,
    getText() {
      return this.text;
    },
  };
  workspace.getConfiguration = () => ({ get: () => enabled });
  workspace.onDidChangeConfiguration = () => ({ dispose() {} });
  workspace.textDocuments = [document];
  window.visibleTextEditors = [{ document }];
  window.activeTextEditor = undefined;
  let tabs: (event: unknown) => void;
  const tab = { input: new TabInputText(uri) };
  window.tabGroups = {
    all: [{ tabs: [tab] }],
    onDidChangeTabs(listener: typeof tabs) {
      tabs = listener;
      return { dispose() {} };
    },
  };

  const keeper = versionKeeper({ ...memoryVersions(), lasting });
  const revisions = previousRevisions(
    () => draft,
    () => {},
    keeper,
  );
  const api = {
    async open() {
      if (error) throw error;
      return { ...saved };
    },
    async save(_home, _kind, _key, _revision, next) {
      store(next, saved.revision + "+");
      return { revision: saved.revision, loaded: true, load_error: null };
    },
    noticed: revisions.noticed,
  } as Partial<EditorAPI> as EditorAPI;
  const sync = documentSync(
    { subscriptions: [] } as unknown as ExtensionContext,
    {
      api,
      lookup: () => draft,
      changed: () => {
        document.text = draft.fileText;
        workspace.change({ document, contentChanges: [{}] });
      },
      stopInspection: () => {},
      showChange: async () => {},
      gone: revisions.gone,
    },
  );
  const remote = {
    home,
    address: home,
    name: "Home",
    client: { result: { capabilities: [] } },
  } as unknown as Remote;

  function store(
    next: ManagedDocument["config"],
    revision: string,
    written?: Written,
  ) {
    saved = { ...saved, config: next, revision, written };
  }

  async function wait() {
    t.mock.timers.tick(1000);
    for (let round = 0; round < 5; round++)
      await new Promise<void>((resolve) => setImmediate(resolve));
  }

  // Home Assistant tells that something happened to this item.
  async function event() {
    sync.refresh(events[ref.kind], {
      data: { url_path: key, domain: "script", service: key },
    });
    await wait();
  }
  sync.changeHome(remote);

  return {
    api,
    draft,
    document,
    sync,
    remote,
    keeper,
    revisions,
    store,
    wait,
    event,
    async change(
      next: ManagedDocument["config"],
      revision: string,
      written?: Written,
    ) {
      store(next, revision, written);
      await event();
    },
    type(text: string) {
      document.text = text;
      draft.text = text;
    },
    fail(code?: string) {
      error = code && Object.assign(new Error(code), { code });
    },
    closeTab() {
      window.tabGroups.all = [];
      tabs({ closed: [tab] });
    },
    async lines() {
      const { versions } = await keeper.list({ home, ref, key });
      return versions.map(({ origin, revision, by, found }) =>
        [origin, revision, by, found && "found"].filter(Boolean).join(" "),
      );
    },
  };
}

test("a change in the browser keeps what the tab had before it", async (t) => {
  const f = open(t);
  await f.wait();
  assert.deepEqual(await f.lines(), []);

  await f.change({ alias: "Two" }, "v2");
  assert.deepEqual(await f.lines(), ["outside v2", "before v1 found"]);
  const { versions } = await f.keeper.list({
    home,
    ref: f.draft.ref,
    key: "hall",
  });
  assert.equal(versions[1].text, "alias: One\n");
});

test("an agent and the browser right after each other", async (t) => {
  const f = open(t);
  await f.wait();
  await f.change({ alias: "Two" }, "v2", { by: "agent", since: ["v1"] });
  await f.change({ alias: "Three" }, "v3");
  assert.deepEqual(await f.lines(), [
    "outside v3",
    "outside v2 agent",
    "before v1 found",
  ]);

  // So quickly that this window only sees the end of it.
  f.store({ alias: "Four" }, "v4", { by: "agent", since: ["v3"] });
  f.sync.refresh("automation_reloaded", {});
  await f.change({ alias: "Five" }, "v5");
  assert.deepEqual((await f.lines()).slice(0, 2), ["outside v5", "outside v3"]);
});

test("your own save that comes back as an event is not from outside", async (t) => {
  const f = open(t);
  await f.wait();
  f.type("alias: Mine\n");
  f.draft.busy = true;
  const saving = f.draft.publish(f.api, "alias: Mine\n");
  // Home Assistant reloads while the save is on its way.
  await f.event();
  await saving;
  f.draft.busy = false;
  await f.event();
  assert.deepEqual(await f.lines(), []);
  assert.equal(f.draft.revision, "v1+");
});

test("somebody else can change it while a save is on its way", async (t) => {
  const f = open(t);
  await f.wait();
  f.type("alias: Mine\n");
  f.draft.busy = true;
  await f.draft.publish(f.api, "alias: Mine\n");
  f.store({ alias: "Theirs" }, "v3");
  await f.event();
  f.draft.busy = false;
  await f.wait();
  assert.deepEqual(await f.lines(), ["outside v3 found", "before v1+ found"]);
});

test("a save without an answer is not called a change of somebody else", async (t) => {
  const f = open(t);
  await f.wait();
  f.type("alias: Mine\n");
  f.draft.unanswered = true;
  await f.change({ alias: "Mine" }, "v2");
  assert.deepEqual(await f.lines(), ["saved v2", "before v1 found"]);

  // This can be that save with something on top. Nobody knows.
  f.type("alias: Mine again\n");
  f.draft.unanswered = true;
  await f.change({ alias: "Theirs" }, "v3");
  assert.deepEqual(await f.lines(), ["saved v2", "before v1 found"]);
});

test("a change while disconnected is found when the connection is back", async (t) => {
  const f = open(t);
  await f.wait();
  f.sync.changeHome();
  f.store({ alias: "Two" }, "v2");
  await f.wait();
  assert.deepEqual(await f.lines(), []);

  f.sync.changeHome({ ...f.remote });
  await f.wait();
  assert.deepEqual(await f.lines(), ["outside v2 found", "before v1 found"]);
});

test("a tab with edits keeps the version it started from, once", async (t) => {
  const f = open(t);
  await f.wait();
  f.type("alias: Mine\n");
  await f.change({ alias: "Two" }, "v2");
  assert.ok(f.draft.conflict);
  await f.event();
  await f.draft.remote(f.api);
  assert.deepEqual(await f.lines(), ["outside v2", "before v1 found"]);
  assert.equal(f.document.text, "alias: Mine\n");
});

test("a save that finds another version keeps the one from before", async (t) => {
  const f = open(t);
  await f.wait();
  f.type("alias: Mine\n");
  f.store({ alias: "Two" }, "v2");
  await assert.rejects(f.draft.publish(f.api, "alias: Mine\n"), {
    code: "conflict",
  });
  await f.wait();
  assert.deepEqual(await f.lines(), ["outside v2 found", "before v1 found"]);
});

test("a dashboard", async (t) => {
  const f = open(t, {
    ref: { kind: "dashboard", id: "dash-home" },
    key: "dash-home",
    config: { views: [] },
  });
  await f.wait();
  // A new title is not in what the dashboard shows.
  await f.change({ views: [] }, "v1b");
  assert.deepEqual(await f.lines(), []);
  await f.change({ views: [{ title: "Hall" }] }, "v2", {
    by: "agent",
    since: ["v1b"],
  });
  assert.deepEqual(await f.lines(), ["outside v2 agent", "before v1b found"]);
});

test("a script that got a new key", async (t) => {
  const f = open(t, { ref: { kind: "script", id: "script.hall" } });
  await f.wait();
  f.fail("document_replaced");
  await f.event();
  assert.deepEqual(await f.lines(), ["replaced v1"]);
});

test("an item that was deleted and made again", async (t) => {
  const again = open(t, { ref: { kind: "script", id: "script.hall" } });
  await again.wait();
  again.fail("not_found");
  await again.event();
  await again.event();
  assert.deepEqual(await again.lines(), ["gone v1"]);
  again.fail();
  await again.change({ alias: "Made again" }, "v2");
  assert.deepEqual(await again.lines(), ["outside v2", "gone v1"]);
});

test("nothing is kept when that is off", async (t) => {
  const off = open(t, { enabled: false });
  await off.wait();
  await off.change({ alias: "Two" }, "v2");
  off.fail("not_found");
  await off.event();
  assert.deepEqual(await off.lines(), []);
});

test("without a disk, versions go together with the tab", async (t) => {
  const memory = open(t, { lasting: false });
  await memory.wait();
  await memory.change({ alias: "Two" }, "v2");
  assert.equal((await memory.lines()).length, 2);
  memory.closeTab();
  await memory.wait();
  assert.deepEqual(await memory.lines(), []);
});

test("a draft that does not know what it started from says so", async (t) => {
  const f = open(t);
  const { ref } = f.draft;
  const recovered = new Draft(home, ref, {
    key: "hall",
    snapshot: { text: "alias: Mine\n", revision: "v0" },
  });
  const now = {
    key: "hall",
    revision: "v1",
    ownership: "managed",
    config: { alias: "One" },
  } as const;
  f.revisions.noticed(recovered, now, false);
  await f.wait();
  const item = { home, ref, key: "hall" };
  const [version] = (await f.keeper.list(item)).versions;
  assert.equal(version.unseen, true);
  assert.equal(version.text, render(now.config));

  // Without a revision, nobody can say that anything changed.
  await f.keeper.drop(item);
  const unknown = new Draft(home, ref, {
    key: "hall",
    snapshot: { text: "alias: Mine\n", revision: "" },
  });
  f.revisions.noticed(unknown, now, false);
  await f.wait();
  assert.deepEqual(await f.lines(), []);
});
