// What Spook finds out about a save that never got an answer. The files, the
// drafts and the save are the real ones. Only VS Code and the home are not.
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { registerHooks } from "node:module";
import test, { mock } from "node:test";
import { noSummary } from "../summary/none.ts";
import type { ExtensionContext } from "vscode";
import type { Away } from "../../../src/connection/away.ts";
import type { Remote } from "../../../src/connection/session.ts";
import type {
  DocumentKind,
  EditorAPI,
  ManagedDocument,
} from "../../../src/editor/drafts/draft.ts";
import type { Saved } from "../../../src/editor/drafts/history/keeper.ts";
import type { HistoryItem } from "../../../src/editor/drafts/history/versions.ts";
import type { Landed } from "../../../src/editor/drafts/landing.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
export const commands={executeCommand(...args){this.run.push(args)},run:[]},
  languages={async setTextDocumentLanguage(doc){return doc}},
  StatusBarAlignment={},ProgressLocation={},env={},Location={},Position={},SymbolInformation={},SymbolKind={},
  FileType={File:1},FileChangeType={Changed:1},
  FileSystemError={FileNotFound:()=>new Error("FileNotFound"),Unavailable:message=>new Error(message)};
export class Disposable {}
export class TabInputText {}
export class Range {}
export class Selection {}
export class WorkspaceEdit {}
export class EventEmitter {fire(){}}
export class Uri {
  static from(fields){return Object.assign(new Uri(),fields)}
  toString(){return this.scheme+"://"+this.authority+this.path}
}
export const window={registerFileDecorationProvider(){},
  async showWarningMessage(text,...actions){
    this.warnings.push({text,actions:actions.map(({title})=>title)});
    return this.choose?actions[0]:undefined},
  showErrorMessage(text){this.warnings.push({text})},
  setStatusBarMessage(){},showInformationMessage(){},
  async showTextDocument(doc){this.shown.push(doc)},
  warnings:[],shown:[]};
export const workspace={
  registerFileSystemProvider(scheme,provider){this.provider=provider;this.textDocuments=[]},
  registerTextDocumentContentProvider(){},
  onDidOpenTextDocument(listener){this.opened=listener},
  onDidSaveTextDocument(){},
  onDidChangeTextDocument(listener){this.typed=listener},
  onDidCloseTextDocument(listener){this.closed=listener},
  async openTextDocument(uri){
    const live=this.textDocuments.find(doc=>doc.uri.toString()===uri.toString());
    if(live) return live;
    let text=new TextDecoder().decode(await this.provider.readFile(uri));
    const doc={uri,languageId:"spook-yaml",version:1,isClosed:false,isDirty:false,getText:()=>text,
      type:(next)=>{text=next;doc.version++;doc.isDirty=true;this.typed({document:doc,contentChanges:[{text:next}]})},
      close:()=>{doc.isClosed=true;this.textDocuments.splice(this.textDocuments.indexOf(doc),1);this.closed(doc)},
      save:async()=>{
        await this.provider.writeFile(uri,new TextEncoder().encode(text),{create:true,overwrite:true});
        doc.isDirty=false;return true}};
    this.textDocuments.push(doc);
    this.opened(doc);
    return doc;
  },
};
`);
const { commands, window, workspace } = await import(stub);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: stub, shortCircuit: true } : next(name, context),
});
const { registerFiles } =
  await import("../../../src/editor/workspace/draft-files.ts");
const { lostSaves } = await import("../../../src/editor/drafts/lost-save.ts");
const { Draft } = await import("../../../src/editor/drafts/draft.ts");
const { draftEdits } =
  await import("../../../src/editor/drafts/save-editor.ts");
hooks.deregister();

const home = "https://house.example/";
// Node makes a hash on another thread, and on a busy machine that takes longer
// than any wait here. Most of these tests see that nothing happens, so there is
// nothing to wait for either. At once, everything is done when a timer ends.
mock.method(
  crypto.subtle,
  "digest",
  async (_: string, data: Uint8Array) =>
    Uint8Array.from(hash("sha256", data, "buffer")).buffer,
);

const settle = () => new Promise((done) => setTimeout(done, 20));
// Looking at what is saved can take longer than that on a busy machine.
async function looked(
  start: () => void,
  find: () => { busy: boolean } | undefined,
) {
  const wasBusy = find()?.busy;
  start();
  await settle();
  while (!wasBusy && find()?.busy) await settle();
}
const edited = "alias: Hallway\nsequence: []\n";

type Reply = "stored" | "not stored";

async function setup(kind: DocumentKind = "script") {
  const state = new Map<string, unknown>();
  const secrets = new Map<string, string>();
  const memento = {
    keys: () => [...state.keys()],
    get: (key: string) => state.get(key),
    async update(key: string, value: unknown) {
      if (value === undefined) state.delete(key);
      else state.set(key, value);
    },
  };
  const context = {
    subscriptions: [],
    globalState: memento,
    workspaceState: memento,
    secrets: {
      get: async (key: string) => secrets.get(key),
      store: async (key: string, value: string) => void secrets.set(key, value),
      delete: async (key: string) => void secrets.delete(key),
    },
  } as unknown as ExtensionContext;
  window.warnings = [];
  window.shown = [];
  window.choose = false;
  commands.run = [];

  const connection = () =>
    ({
      home,
      address: home,
      name: "My Home",
      client: { result: { capabilities: [] } },
    }) as unknown as Remote;
  let remote: Remote | undefined = connection();
  let saved: ManagedDocument = {
    key: "42",
    revision: "r1",
    ownership: "managed",
    config: { alias: "Hall", sequence: [] },
  };
  const calls = { reads: 0, writes: 0 };
  let reply: Reply = "stored";
  let drops = true;
  let away = true;
  let read = async () => saved;
  const api: EditorAPI = {
    choose: async () => undefined,
    async open() {
      calls.reads++;
      return read();
    },
    async save(_home, _kind, _key, _revision, config) {
      calls.writes++;
      if (reply === "stored") saved = { ...saved, revision: "r2", config };
      if (drops) remote = undefined;
      throw Object.assign(new Error("lost"), { code: "uncertain_save" });
    },
  };
  const files = registerFiles(context, api);
  const landed: Landed[] = [];
  const history: { item: HistoryItem; save: Saved }[] = [];
  let refreshed = 0;
  const lost = lostSaves({
    api,
    files,
    current: () => remote,
    away: () => (away ? ({ home } as Away) : undefined),
    landed: (save) => landed.push(save),
    keepPrevious: () => true,
    keepVersion: (_, item, save) => history.push({ item, save }),
    settled: () => refreshed++,
  });
  const { save } = draftEdits({
    globalState: memento as never,
    api,
    files,
    current: () => remote,
    stopInspection() {},
    refreshExplorer() {},
    adopted() {},
    paint() {},
    rejected: async () => {},
    summary: noSummary,
    tryNow: async () => {},
    compareOriginal: async () => {},
    landed: (save) => landed.push(save),
    keepVersion: () => assert.fail("This home never answers a save"),
    putBack: { review: async () => {}, offerBefore() {} },
    findVersion: async () => undefined,
    combine: async () => false,
    unanswered: lost.sent,
    kept() {},
  });

  const ref = { kind, id: kind + ".hall" };
  const uri = await files.attach(home, ref, saved);
  const doc = await workspace.openTextDocument(uri);
  doc.type(edited);
  await doc.save();
  const before = { ...calls };

  return {
    api,
    doc,
    uri,
    files,
    lost,
    landed,
    history,
    draft: () => files.lookup(uri)!,
    save: () => save(doc, files.lookup(uri)!),
    async drop(how: Reply) {
      reply = how;
      await assert.rejects(this.save(), { code: "uncertain_save" });
      before.reads = calls.reads;
    },
    stay(how: Reply) {
      reply = how;
      drops = false;
    },
    signOut() {
      away = false;
    },
    disconnect() {
      remote = undefined;
    },
    async reconnect(starting = false) {
      remote = { ...connection(), starting };
      await looked(
        () => lost.changeHome(remote),
        () => files.lookup(uri),
      );
    },
    async started() {
      remote!.starting = false;
      await looked(
        () => lost.changeHome(remote),
        () => files.lookup(uri),
      );
    },
    store(config: ManagedDocument["config"], revision: string) {
      saved = { ...saved, config, revision };
    },
    reading(next: typeof read) {
      read = next;
    },
    saved: () => saved,
    // Only what was read since the save got lost.
    reads: () => calls.reads - before.reads,
    writes: () => calls.writes,
    refreshed: () => refreshed,
    kept: async () => (await files.localChanges()).found.length,
  };
}

test("a save that arrived counts as saved, after one look and no second write", async () => {
  const house = await setup();
  await house.drop("stored");
  assert.equal(house.lost.unconfirmed(house.draft()), true);
  assert.equal(await house.kept(), 1);

  await house.reconnect();
  assert.equal(house.reads(), 1);
  assert.equal(house.writes(), 1);
  assert.equal(house.draft().snapshot, undefined);
  assert.equal(house.draft().revision, "r2");
  assert.equal(house.draft().unanswered, false);
  assert.equal(house.draft().busy, false);
  assert.equal(await house.kept(), 0);
  assert.equal(house.lost.unconfirmed(house.draft()), false);
  assert.deepEqual(window.warnings, []);
  const [{ checked, loaded, newer, submitted }] = house.landed;
  // Being saved is not the same as running.
  assert.deepEqual(
    { checked, loaded, newer, submitted },
    { checked: "reconnected", loaded: false, newer: false, submitted: edited },
  );

  await house.reconnect();
  assert.equal(house.reads(), 1);
  assert.equal(house.landed.length, 1);
});

test("a save that arrived without an answer is in the history, and can be undone", async () => {
  const house = await setup();
  await house.drop("stored");
  assert.equal(house.history.length, 0);
  assert.equal(house.draft().hasPrevious, false);

  await house.reconnect();
  const [{ item, save }] = house.history;
  assert.equal(house.history.length, 1);
  assert.deepEqual(item, {
    home,
    ref: { kind: "script", id: "script.hall" },
    key: "42",
  });
  assert.equal(save.text, edited);
  assert.equal(save.revision, "r2");
  assert.equal(save.before?.revision, "r1");
  const { previous } = await house.draft().reviewPrevious(house.api);
  assert.deepEqual(previous, {
    text: "alias: Hall\nsequence: []\n",
    revision: "r1",
  });
});

test("a save that never arrived is not in the history", async () => {
  const house = await setup();
  await house.drop("not stored");
  await house.reconnect();
  assert.deepEqual(house.history, []);
  assert.equal(house.draft().hasPrevious, false);
});

test("Home Assistant may write the same thing in another way", async () => {
  const house = await setup();
  await house.drop("stored");
  house.store({ sequence: [], alias: "Hallway" }, "r3");
  await house.reconnect();
  assert.equal(house.landed.length, 1);
  assert.equal(house.draft().revision, "r3");
});

test("a save that never arrived says so, and offers it instead of doing it", async () => {
  const house = await setup();
  await house.drop("not stored");
  await house.reconnect();
  assert.deepEqual(window.warnings, [
    {
      text: "Hallway was not saved to My Home. Your draft is still here.",
      actions: ["Save to My Home"],
    },
  ]);
  assert.deepEqual(house.landed, []);
  assert.deepEqual(commands.run, []);
  assert.equal(house.writes(), 1);
  assert.equal(house.draft().snapshot?.text, edited);
  assert.equal(house.draft().unanswered, false);
  assert.equal(await house.kept(), 1);
  assert.ok(house.refreshed());
});

test("the button saves the draft like any other save, also when the tab was closed", async () => {
  for (const closed of [false, true]) {
    const house = await setup();
    window.choose = true;
    await house.drop("not stored");
    if (closed) house.doc.close();
    await house.reconnect();
    assert.equal(commands.run.length, 1);
    const [command, uri] = commands.run[0];
    assert.equal(command, "spook.saveDocument");
    assert.equal(uri.toString(), house.uri.toString());
    assert.equal(window.shown[0].getText(), edited);
    assert.equal(window.shown[0] === house.doc, !closed);
    assert.equal(house.writes(), 1);
  }
});

test("another version in the home is for somebody to look at", async () => {
  const house = await setup();
  await house.drop("stored");
  house.store({ alias: "Attic", sequence: [] }, "r9");
  await house.reconnect();
  assert.match(window.warnings[0].text, /not the one you saved/);
  assert.deepEqual(window.warnings[0].actions, [
    "Resolve Changes…",
    "Compare with Saved",
  ]);
  assert.deepEqual(house.landed, []);
  assert.equal(house.draft().snapshot?.text, edited);
  assert.equal(house.draft().revision, "r1");
});

test("not being able to read it is not the same as not being saved", async () => {
  const house = await setup();
  await house.drop("stored");
  house.reading(async () => {
    throw new Error("no");
  });
  await house.reconnect();
  assert.equal(window.warnings.length, 1);
  assert.match(
    window.warnings[0].text,
    /could not read .*may be saved already/,
  );
  assert.deepEqual(window.warnings[0].actions, ["Compare with Saved"]);
  assert.equal(house.draft().unanswered, true);
  assert.equal(house.draft().snapshot?.text, edited);
  assert.deepEqual(house.landed, []);
});

test("a connection that drops again only means that Spook looks later", async () => {
  const house = await setup();
  await house.drop("stored");
  house.reading(async () => {
    house.disconnect();
    throw Object.assign(new Error("gone"), { code: "disconnected" });
  });
  await house.reconnect();
  assert.deepEqual(window.warnings, []);
  assert.equal(house.lost.unconfirmed(house.draft()), true);

  house.reading(async () => house.saved());
  await house.reconnect();
  assert.equal(house.landed.length, 1);
});

test("a home that is still starting is asked when it is done", async () => {
  const house = await setup();
  await house.drop("stored");
  await house.reconnect(true);
  assert.equal(house.reads(), 0);
  await house.started();
  assert.equal(house.landed.length, 1);
});

test("leaving the home forgets what was sent", async () => {
  const house = await setup();
  await house.drop("stored");
  house.lost.clear();
  await house.reconnect();
  assert.equal(house.reads(), 0);
  assert.equal(house.landed.length, 0);

  // Signing out can also come before the save hears that it got no answer.
  const signedOut = await setup();
  signedOut.signOut();
  await signedOut.drop("stored");
  assert.equal(signedOut.lost.unconfirmed(signedOut.draft()), false);
  await signedOut.reconnect();
  assert.equal(signedOut.reads(), 0);
});

test("a tab that was closed in the meantime leaves no draft of what is saved", async () => {
  const house = await setup();
  await house.drop("stored");
  house.doc.close();
  await house.reconnect();
  assert.equal(await house.kept(), 0);
  assert.equal(house.landed[0].newer, false);
});

test("newer edits stay a draft, on top of what turned out to be saved", async () => {
  const newer = edited + "mode: single\n";
  for (const reopened of [false, true]) {
    const house = await setup();
    await house.drop("stored");
    let { doc } = house;
    if (reopened) {
      doc.close();
      const uri = await house.files.attach(
        home,
        { kind: "script", id: "script.hall" },
        house.saved(),
      );
      doc = await workspace.openTextDocument(uri);
    }
    doc.type(newer);
    await doc.save();
    await house.reconnect();
    assert.equal(house.landed[0].newer, true);
    assert.equal(house.draft().snapshot?.text, newer);
    assert.equal(house.draft().original, edited);
    assert.equal(house.draft().revision, "r2");
    assert.equal(await house.kept(), 1);
  }
});

test("without a drop, Spook looks right away", async () => {
  const house = await setup();
  house.stay("stored");
  await house.save();
  assert.equal(house.landed[0].checked, "connected");
  assert.equal(house.draft().snapshot, undefined);

  const refused = await setup();
  refused.stay("not stored");
  await refused.save();
  assert.match(window.warnings[0].text, /was not saved/);
  assert.equal(refused.writes(), 1);

  // The save itself goes on with both versions, so one message is enough.
  const both = await setup();
  both.stay("stored");
  const read = [both.saved(), { ...both.saved(), revision: "r9" }];
  both.reading(async () => ({
    ...read.shift()!,
    config: { alias: read.length ? "Hall" : "Attic" },
  }));
  await assert.rejects(both.save(), { code: "conflict" });
  assert.deepEqual(window.warnings, []);
});

test("one timer waits for all the drafts that somebody is busy with", async (t) => {
  const house = await setup();
  await house.drop("stored");
  const [doc] = workspace.textDocuments;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const quiet = async () => {
    for (let i = 0; i < 20; i++)
      await new Promise((resolve) => setImmediate(resolve));
  };

  let remote: Remote | undefined;
  const reads: string[] = [];
  const landed: string[] = [];
  const lost = lostSaves({
    api: {
      ...house.api,
      async open(_home, { id }) {
        reads.push(id);
        return { ...house.saved(), key: id };
      },
    },
    files: house.files,
    current: () => remote,
    away: () => ({ home }) as Away,
    landed: ({ ref }) => landed.push(ref.id),
    keepVersion() {},
    settled() {},
  });
  const drafts = ["one", "two", "three"].map((id) => {
    const draft = new Draft(
      home,
      { kind: "script", id },
      { ...house.saved(), key: id },
    );
    draft.busy = true;
    return draft;
  });
  const here = { home, name: "My Home" } as unknown as Remote;
  for (const draft of drafts)
    await lost.sent({
      doc,
      draft,
      remote: here,
      submitted: edited,
      config: house.saved().config,
    });

  const timers = t.mock.method(globalThis, "setTimeout");
  // Spook works on a draft for as long as it calls that draft busy itself.
  const free = (index: number) => {
    drafts[index].busy = false;
    freed.push(drafts[index]);
  };
  const freed: InstanceType<typeof Draft>[] = [];
  const goesBy = async () => {
    timers.mock.resetCalls();
    t.mock.timers.tick(250);
    await quiet();
    while (freed.some(({ busy }) => busy)) await quiet();
    await quiet();
    return timers.mock.callCount();
  };
  remote = here;
  // Starting and connecting can both ask for the same look.
  lost.changeHome(here);
  lost.changeHome(here);
  await quiet();
  for (let i = 0; i < 5; i++) assert.equal(await goesBy(), 1);
  assert.deepEqual(reads, []);

  // Each one gets one look, once somebody is done with it.
  free(1);
  assert.equal(await goesBy(), 1);
  assert.deepEqual(reads, ["two"]);
  free(0);
  assert.equal(await goesBy(), 1);
  assert.deepEqual(reads, ["two", "one"]);
  assert.deepEqual(landed, reads);

  // Nothing goes on for a home that is gone.
  lost.clear();
  free(2);
  assert.equal(await goesBy(), 0);
  assert.deepEqual(reads, ["two", "one"]);
});

const views = "views: []\n";
async function lostDashboard(
  list: unknown,
  found?: ManagedDocument["config"],
  // What somebody does with the tab before the home is back.
  meanwhile?: (house: Awaited<ReturnType<typeof setup>>, doc: any) => unknown,
) {
  const house = await setup();
  const doc: any = await house.files.openNew(home, "dashboard", views);
  const draft = house.files.lookup(doc.uri)!;
  draft.revision = "creating";
  await house.files.persist(doc.uri, draft);
  const opened: string[] = [];
  const remote = {
    home,
    address: home,
    name: "My Home",
    client: {
      result: { capabilities: [] },
      async request(type: string) {
        opened.push(type);
        if (list instanceof Error) throw list;
        return list;
      },
    },
  } as unknown as Remote;
  let current: Remote | undefined;
  const landed: Landed[] = [];
  const history: HistoryItem[] = [];
  const lost = lostSaves({
    api: {
      async open(_home: string, ref: { id: string }) {
        opened.push(ref.id);
        return {
          key: ref.id,
          revision: "d1",
          ownership: "managed",
          config: found,
        };
      },
    } as unknown as EditorAPI,
    files: house.files,
    current: () => current,
    away: () => ({ home }) as Away,
    landed: (save) => landed.push(save),
    keepVersion: (_, item) => history.push(item),
    settled() {},
  });
  assert.equal(
    await lost.sent({
      doc,
      draft,
      remote,
      submitted: views,
      config: { views: [] },
      path: "wall-panel",
    }),
    undefined,
  );
  await meanwhile?.(house, doc);
  current = remote;
  await looked(
    () => lost.changeHome(remote),
    () => house.files.lookup(doc.uri),
  );
  return {
    house,
    draft: house.files.lookup(doc.uri)!,
    landed,
    history,
    opened,
    warnings: window.warnings,
  };
}

test("a new dashboard is only looked up at the address it asked for", async () => {
  const other = { url_path: "wall-panel-2", title: "New dashboard" };
  const mine = { url_path: "wall-panel" };

  const made = await lostDashboard([other, mine], { views: [] });
  assert.deepEqual(made.opened, ["lovelace/dashboards/list", "wall-panel"]);
  assert.equal(made.draft.key, "wall-panel");
  assert.equal(made.draft.revision, "d1");
  assert.equal(made.landed[0].ref.id, "wall-panel");
  assert.equal(made.landed[0].loaded, true);
  assert.deepEqual(made.history, [
    { home, ref: { kind: "dashboard", id: "wall-panel" }, key: "wall-panel" },
  ]);

  const missing = await lostDashboard([other]);
  assert.deepEqual(missing.opened, ["lovelace/dashboards/list"]);
  assert.equal(missing.draft.revision, "");
  assert.match(missing.warnings[0].text, /was not saved to My Home/);
  assert.deepEqual(missing.warnings[0].actions, ["Save to My Home"]);

  const different = await lostDashboard([mine], { views: [{}] });
  assert.equal(different.draft.revision, "creating");
  assert.match(different.warnings[0].text, /cannot tell if your save made it/);

  const unknown = await lostDashboard(new Error("no"));
  assert.equal(unknown.draft.revision, "creating");
  assert.match(unknown.warnings[0].text, /could not check/);
  for (const { landed, history } of [missing, different, unknown])
    assert.deepEqual([landed, history], [[], []]);
});

test("a new dashboard that is found keeps what was typed in a tab that closed again", async () => {
  const newer = views + "title: Hall\n";
  const { house, landed } = await lostDashboard(
    [{ url_path: "wall-panel" }],
    { views: [] },
    async ({ files }, first) => {
      first.close();
      const local = (await files.localChanges()).found.find(({ key }) =>
        key.startsWith("new:"),
      )!;
      const again: any = await files.reopenLocal(local);
      again.type(newer);
      await again.save();
      again.close();
    },
  );
  assert.equal(landed[0].newer, true);
  const kept = (await house.files.localChanges()).found.find(
    ({ ref }) => ref.kind === "dashboard",
  )!;
  assert.equal(kept.key, "wall-panel");
  const last = await house.files.reopenLocal(kept);
  assert.equal(last.getText(), newer);
  assert.equal(house.files.lookup(last.uri)?.original, views);
});
