// VS Code restores a dirty editor after a window reload from its own backup.
// TextFileEditorModel.doResolve returns after resolveFromBackup, so the file
// system provider never sees a readFile for that tab. It only gets stat.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { noSummary } from "../summary/none.ts";
import { waitFor } from "../../wait-for.ts";
import type { ExtensionContext, Uri } from "vscode";
import {
  render,
  type EditorAPI,
  type ManagedDocument,
} from "../../../src/editor/drafts/draft.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
export const commands={executeCommand(){}},languages={registerWorkspaceSymbolProvider(){},async setTextDocumentLanguage(doc){return doc}},
  FileType={File:1},FileChangeType={Changed:1,Created:2,Deleted:3},
  FileSystemError={FileNotFound:()=>new Error("FileNotFound"),Unavailable:message=>new Error(message)},
  Location={},Position={},SymbolInformation={},SymbolKind={};
export class Disposable {}
export class Range {}
export class Selection {}
export class WorkspaceEdit {}
export class TabInputText {}
export class EventEmitter {fire(){}}
export class Uri {
  static from(fields){return Object.assign(new Uri(),fields)}
  static joinPath(root,...path){return Uri.from({...root,path:[root.path,...path].join("/")})}
  with(fields){return Uri.from({...this,...fields})}
  toString(){return this.scheme+"://"+this.authority+this.path+(this.query?"?"+this.query:"")}
}
export const window={registerFileDecorationProvider(){},
  showWarningMessage(message){this.messages.push(message)},
  async showInformationMessage(message){this.messages.push(message)},
  setStatusBarMessage(message){this.messages.push(message)},messages:[]};
export const workspace={
  registerFileSystemProvider(scheme,provider){this.provider=provider;this.textDocuments=[]},
  registerTextDocumentContentProvider(scheme,provider){this.comparisons=provider},
  onDidOpenTextDocument(listener){this.opened=listener},
  onDidSaveTextDocument(listener){this.saved=listener},
  onDidChangeTextDocument(listener){this.typed=listener},onDidCloseTextDocument(listener){this.closed=listener},
  document(uri,text,isDirty){
    const provider=()=>this.provider;
    const clean=text;
    const doc={uri,languageId:"spook-yaml",version:1,isClosed:false,isDirty,getText:()=>text,
      type:(next)=>{text=next;doc.version++;doc.isDirty=true;this.typed({document:doc,contentChanges:[{}]})},
      dirty:()=>{doc.isDirty=true;this.typed({document:doc,contentChanges:[]})},
      back:()=>{text=clean;doc.isDirty=false;this.typed({document:doc,contentChanges:[{}]})},
      // Revert File reads the file while the document is still unsaved.
      revert:async()=>{text=new TextDecoder().decode(await provider().readFile(uri));doc.isDirty=false;this.typed({document:doc,contentChanges:[{}]})},
      async save(){
        // FileService.validateWriteFile: a newer file of the same size passes.
        const stat=await provider().stat(uri);
        if(this.meta&&this.meta.mtime<stat.mtime&&this.meta.size!==stat.size) return false;
        await provider().writeFile(uri,new TextEncoder().encode(text),{create:true,overwrite:true});
        this.isDirty=false;return true},
      // TextFileEditorModel calls a version it saved before clean, also while
      // it is still writing a newer one.
      undoDuringSave:async()=>{
        const saving=provider().writeFile(uri,new TextEncoder().encode(text),{create:true,overwrite:true});
        text=clean;doc.version++;doc.isDirty=false;this.typed({document:doc,contentChanges:[{}]});
        await saving;
        this.saved(doc)}};
    this.textDocuments.push(doc);
    this.opened(doc);
    return doc;
  },
  async openTextDocument(uri){
    const live=this.textDocuments.find(doc=>doc.uri.toString()===uri.toString());
    if(live) return live;
    return this.document(uri,new TextDecoder().decode(await this.provider.readFile(uri)),false);
  },
};
`);
const { window, workspace, Uri: MockUri } = await import(stub);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: stub, shortCircuit: true } : next(name, context),
});
const { registerFiles } =
  await import("../../../src/editor/workspace/draft-files.ts");
const { draftEdits } =
  await import("../../../src/editor/drafts/save-editor.ts");
hooks.deregister();

const home = "https://house.example/";
const ref = { kind: "automation", id: "automation.hall" } as const;
const night = { kind: "script", id: "script.night" } as const;

function setup() {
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
    globalState: {
      ...memento,
      get: (key: string, fallback?: unknown) => state.get(key) ?? fallback,
    },
    workspaceState: memento,
    secrets: {
      get: async (key: string) => secrets.get(key),
      store: async (key: string, value: string) => void secrets.set(key, value),
      delete: async (key: string) => void secrets.delete(key),
    },
  } as unknown as ExtensionContext;
  let saved: ManagedDocument = {
    key: "42",
    revision: "r1",
    ownership: "managed",
    config: { alias: "Hall", triggers: [{ trigger: "time", at: "07:00:00" }] },
  };
  const api: EditorAPI = {
    choose: async () => undefined,
    open: async () => saved,
    async save(_home, _kind, _key, revision, config) {
      if (revision !== saved.revision)
        throw Object.assign(new Error("conflict"), { code: "conflict" });
      saved = { ...saved, revision: revision + "+", config };
      return { revision: saved.revision, loaded: true, load_error: null };
    },
  };
  const remote = { home, client: { result: { capabilities: [] } } };
  // One extension host lifetime: the same storage, fresh in-memory state.
  const start = () => {
    const files = registerFiles(context, api);
    const { save } = draftEdits({
      globalState: memento as never,
      api,
      files,
      current: () => remote as never,
      stopInspection() {},
      refreshExplorer() {},
      adopted() {},
      paint() {},
      rejected: async () => {},
      summary: noSummary,
      tryNow: async () => {},
      compareOriginal: async () => {},
      landed() {},
      keepVersion() {},
      putBack: { review: async () => {}, offerBefore() {} },
      findVersion: async () => undefined,
      combine: async () => false,
      unanswered: async () => undefined,
      kept() {},
    });
    return { files, save };
  };
  return {
    start,
    state,
    api,
    remoteEdit(config: ManagedDocument["config"]) {
      saved = { ...saved, revision: "r2", config };
    },
    saved: () => saved,
  };
}

type Files = ReturnType<ReturnType<typeof setup>["start"]>["files"];

// Everything that goes to storage waits in one line, and so does this question.
const stored = (files: Files) => files.localChanges();

// After a reload the typing is back first, and its draft follows.
const recovered = (files: Files, uri: Uri) =>
  waitFor("the draft of the typing", () => files.lookup(uri));

async function typedThenReloaded(home_: ReturnType<typeof setup>) {
  const first = home_.start();
  const uri: Uri = await first.files.attach(home, ref, home_.saved());
  const doc = await workspace.openTextDocument(uri);
  await stored(first.files);
  // The backup keeps the file stamp from when the tab was read. A moment
  // earlier, so whatever comes after it is newer.
  const meta = await workspace.provider.stat(uri);
  meta.mtime--;
  const backup = render(home_.saved().config).replace("Hall", "My edit");
  doc.type(backup);
  await stored(first.files);
  return { uri, backup, meta };
}

test("unsaved typing in a managed draft can still be saved after a window reload", async () => {
  const house = setup();
  const { uri, backup } = await typedThenReloaded(house);

  const { files } = house.start();
  const doc = workspace.document(uri, backup, true);
  await recovered(files, uri);
  assert.equal(files.lookup(uri)?.revision, "r1");
  assert.ok(await doc.save());
  assert.equal((await files.localChanges()).found.length, 1);
});

test("an open tab with typing goes along when its home was joined with another one", async () => {
  const kept = "https://kept.example/";
  const house = setup();
  const { uri, backup } = await typedThenReloaded(house);
  house.state.set("spook.joinedHomes", { [home]: kept });

  const { files } = house.start();
  const doc = workspace.document(uri, backup, true);
  await recovered(files, uri);
  assert.equal(files.lookup(uri)?.home, kept);
  assert.equal(files.lookup(uri)?.revision, "r1");
  assert.ok(await doc.save());
  const { found } = await files.localChanges();
  assert.deepEqual(
    found.map((draft) => draft.home),
    [kept],
  );

  // Opening the item from the home that stays finds this same tab.
  const again = await files.attach(kept, ref, house.saved());
  assert.equal(again.toString(), uri.toString());
  assert.equal(doc.getText(), backup);
});

test("the same item typed in for both homes stays apart when they are joined", async () => {
  const kept = "https://kept.example/";
  const house = setup();
  const { files } = house.start();
  const docs = [];
  for (const [from, name] of [
    [home, "Old"],
    [kept, "Kept"],
  ]) {
    const uri = await files.attach(from, ref, house.saved());
    const doc = await workspace.openTextDocument(uri);
    await stored(files);
    doc.type(render(house.saved().config).replace("Hall", name));
    docs.push(doc);
  }
  // Something else that is typed in stays as it is.
  const other = await files.attach(home, night, {
    ...house.saved(),
    key: "night",
  });
  const elsewhere = await workspace.openTextDocument(other);
  await stored(files);
  elsewhere.type("alias: Night\n");

  assert.equal(await files.keepBoth(home, kept), true);
  assert.deepEqual(
    [...docs, elsewhere].map((doc) => doc.isDirty),
    [false, false, true],
  );
  house.state.set("spook.joinedHomes", { [home]: kept });
  workspace.textDocuments = [];

  const { files: after } = house.start();
  const { found } = await after.localChanges();
  assert.deepEqual(
    found.map((draft) => [draft.home, draft.name ?? draft.ref.id]).sort(),
    [
      [home, ref.id],
      [kept, ref.id],
    ].sort(),
  );
  assert.match(window.messages.at(-1), /has a draft from both addresses/);
});

test("typing that cannot be kept is told, and stays in its tab", async () => {
  const kept = "https://kept.example/";
  const house = setup();
  const { files } = house.start();
  const docs = [];
  for (const from of [home, kept]) {
    const uri = await files.attach(from, ref, house.saved());
    const doc = await workspace.openTextDocument(uri);
    await stored(files);
    doc.type("alias: " + from + "\n");
    doc.save = async () => false;
    docs.push(doc);
  }
  assert.equal(await files.keepBoth(home, kept), false);
  assert.ok(docs.every((doc) => doc.isDirty));
});

test("opening it again from Home Assistant keeps the typing and the tab", async () => {
  const house = setup();
  const { files } = house.start();
  const uri = await files.attach(home, ref, house.saved());
  const doc = await workspace.openTextDocument(uri);
  const typed = doc.getText().replace("Hall", "My edit");
  doc.type(typed);

  // Also when somebody saved another version in the meantime.
  house.remoteEdit({ alias: "Theirs", triggers: [] });
  const again = await files.attach(home, ref, house.saved());

  assert.equal(again.toString(), uri.toString());
  assert.equal(await files.openRegistered(again), doc);
  assert.equal(doc.getText(), typed);
  assert.ok(doc.isDirty);
  assert.equal(files.lookup(uri)?.revision, "r1");
});

test("saving right after the reload waits for the draft", async () => {
  const house = setup();
  const { uri, backup } = await typedThenReloaded(house);
  house.start();
  const doc = workspace.document(uri, backup, true);
  assert.ok(await doc.save());
});

for (const [label, at] of [
  ["same size", "08:00:00"],
  ["other size", "08:00:00.5"],
])
  test(
    "reopening the item from the sidebar must not hide a remote change, " +
      label,
    async () => {
      const house = setup();
      const { uri, backup, meta } = await typedThenReloaded(house);

      // Somebody moves the trigger in the Home Assistant UI meanwhile.
      house.remoteEdit({ alias: "Hall", triggers: [{ trigger: "time", at }] });

      const { files, save } = house.start();
      const doc = workspace.document(uri, backup, true);
      doc.meta = meta;

      // openReference in documents.ts: api.open, attach, openRegistered.
      const item = await house.api.open(home, ref);
      const attached = await files.attach(home, ref, item);
      assert.equal(await files.openRegistered(attached), doc);
      const draft = files.lookup(uri)!;
      assert.equal(
        draft.revision,
        "r1",
        "the text keeps the revision it started from",
      );
      const outcome = await save(doc, draft).then(
        () => "saved without any conflict",
        (error: Error) => error.message,
      );
      assert.deepEqual(
        house.saved().config.triggers,
        [{ trigger: "time", at }],
        outcome +
          "; Home Assistant now has " +
          JSON.stringify(house.saved().config),
      );
    },
  );

test("an undo while Auto Save is writing also undoes the local draft", async () => {
  const house = setup();
  const { files } = house.start();
  const uri: Uri = await files.attach(home, ref, house.saved());
  const doc = await workspace.openTextDocument(uri);
  const before = await workspace.provider.stat(uri);
  const original = doc.getText();

  doc.type(original.replace("Hall", "My edit"));
  await doc.undoDuringSave();
  await stored(files);

  assert.equal(files.lookup(uri)?.text, original);
  assert.equal(files.lookup(uri)?.snapshot, undefined);
  assert.equal((await files.localChanges()).found.length, 0);
  const after = await workspace.provider.stat(uri);
  assert.equal(after.size, before.size);

  // The next edit is a normal one again.
  doc.type(original.replace("Hall", "Another edit"));
  doc.meta = after;
  assert.ok(await doc.save());
  assert.match(files.lookup(uri)!.text, /Another edit/);
});

test("saving leaves a draft alone that an action has changed", async () => {
  const house = setup();
  const { files } = house.start();
  const uri: Uri = await files.attach(home, ref, house.saved());
  const doc = await workspace.openTextDocument(uri);
  const replaced = doc.getText().replace("Hall", "Merged");
  files.lookup(uri)!.text = replaced;

  workspace.saved(doc);
  assert.equal(files.lookup(uri)?.text, replaced);
});

const moved = { trigger: "time", at: "08:00:00" };

test("a search that reads the file first does not decide what the typing started from", async () => {
  const house = setup();
  const { uri, backup } = await typedThenReloaded(house);
  house.remoteEdit({ alias: "Hall", triggers: [moved] });

  const { files: first } = house.start();
  await workspace.provider.readFile(uri);
  const read = first.lookup(uri);
  workspace.document(uri, backup, false).dirty();
  await waitFor(
    "the draft of the typing, instead of what was read",
    () => first.lookup(uri) !== read,
  );
  await stored(first);

  // The second reload trusts what the first one stored.
  const { files, save } = house.start();
  const doc = workspace.document(uri, backup, true);
  await recovered(files, uri);
  assert.equal(files.lookup(uri)?.revision, "r1");
  await assert.rejects(() => save(doc, files.lookup(uri)!), /changed/);
  assert.deepEqual(house.saved().config.triggers, [moved]);
});

test("a restored tab that turns unsaved after it opened gets its draft", async () => {
  const house = setup();
  const { uri, backup } = await typedThenReloaded(house);
  const { files } = house.start();
  const doc = workspace.document(uri, backup, false);
  assert.equal(files.lookup(uri), undefined);
  doc.dirty();
  await recovered(files, uri);
  assert.equal(files.lookup(uri)?.revision, "r1");
});

test("Revert File after a reload brings back what Home Assistant has", async () => {
  const house = setup();
  const { uri, backup } = await typedThenReloaded(house);
  house.remoteEdit({ alias: "Hall", triggers: [moved] });
  const { files, save } = house.start();
  const doc = workspace.document(uri, backup, true);
  await recovered(files, uri);
  await doc.revert();
  assert.equal(doc.getText(), render(house.saved().config));
  assert.equal((await files.localChanges()).found.length, 0);

  // The next edit starts from there, so it saves without a conflict.
  doc.type(doc.getText().replace("Hall", "Landing"));
  await save(doc, files.lookup(uri)!);
  assert.equal(house.saved().config.alias, "Landing");
});

test("Don't Save after a reload leaves no local draft", async () => {
  const house = setup();
  const { uri, backup } = await typedThenReloaded(house);
  const { files } = house.start();
  const doc = workspace.document(uri, backup, true);
  await recovered(files, uri);
  doc.isClosed = true;
  workspace.textDocuments = [];
  workspace.closed(doc);
  assert.equal(await files.hasDrafts(home), false);
});

test("typing while Home Assistant saves is no conflict after a reload", async () => {
  const house = setup();
  const { files, save } = house.start();
  const uri = await files.attach(home, ref, house.saved());
  const doc: any = await workspace.openTextDocument(uri);
  await stored(files);
  doc.type(doc.getText().replace("Hall", "One"));
  const send = house.api.save;
  house.api.save = async (...request) => {
    doc.type(doc.getText().replace("One", "Two"));
    return send(...request);
  };
  await save(doc, files.lookup(uri)!);
  house.api.save = send;
  await stored(files);

  const next = house.start();
  const restored = workspace.document(uri, doc.getText(), true);
  await recovered(next.files, uri);
  await next.save(restored, next.files.lookup(uri)!);
  assert.equal(house.saved().config.alias, "Two");
});

// A home opened as a folder, where the filename is the entity ID.
function mountedHome(t: { after(fn: () => void): void }) {
  const house = setup();
  const root = MockUri.from({
    scheme: "spook",
    authority: "house",
    path: "/w",
  });
  house.state.set("spook.workspaceRoots", [{ home, uri: root.toString() }]);
  workspace.workspaceFolders = [{ uri: root }];
  t.after(() => (workspace.workspaceFolders = undefined));
  let listing: unknown[] = [];
  const remote = {
    home,
    address: home,
    client: {
      result: { capabilities: ["editor.files"] },
      subscribe: async () => () => {},
      request: async () => listing,
    },
  };
  async function list(files: any, rows: unknown[]) {
    listing = rows;
    files.mounted.update(remote);
    const names = await files.mounted.readDirectory(
      MockUri.joinPath(root, "automations"),
    );
    await stored(files);
    return names;
  }
  return { house, list };
}
const listed = (key: string) => [{ kind: "automation", id: ref.id, key }];

test("an unreadable automations.yaml does not lose the address of an open tab", async (t) => {
  const { house, list } = mountedHome(t);
  const { files } = house.start();
  const names = await list(files, listed("42"));
  assert.equal(names.length, 1);
  const uri = await files.attach(home, ref, house.saved());
  const doc: any = await workspace.openTextDocument(uri);
  await stored(files);
  const broken = [{ kind: "automation", unreadable: "storage_error" }];
  assert.deepEqual(await list(files, broken), names);
  await list(files, listed("42"));
  doc.type(doc.getText().replace("Hall", "My edit"));
  await stored(files);

  const next = house.start();
  await list(next.files, listed("42"));
  const restored = workspace.document(uri, doc.getText(), true);
  await recovered(next.files, uri);
  assert.equal(next.files.lookup(uri)?.revision, "r1");
  assert.ok(await restored.save());
});

for (const gone of [false, true])
  test(
    "typing in a replaced automation leaves its filename to the new one" +
      (gone ? ", also when it was gone first" : ""),
    async (t) => {
      const { house, list } = mountedHome(t);
      const { files } = house.start();
      await list(files, listed("42"));
      const uri = await files.attach(home, ref, house.saved());
      const doc: any = await workspace.openTextDocument(uri);
      await stored(files);

      house.saved().key = "43";
      await list(files, gone ? [] : listed("43"));
      doc.type(doc.getText().replace("Hall", "Old"));
      await stored(files);
      await list(files, listed("43"));
      doc.isDirty = false;
      doc.isClosed = true;
      workspace.textDocuments = [];
      workspace.closed(doc);

      await workspace.provider.readFile(uri);
      assert.equal(files.lookup(uri)?.key, "43");
    },
  );

const monday = Date.parse("2026-12-07T09:00:00");
const hour = 3_600_000;

async function editTimes(files: ReturnType<ReturnType<typeof setup>["start"]>) {
  const { found } = await files.files.localChanges(new Map());
  return found.map(({ edited }) => edited);
}

test("only typing changes when a draft was edited", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: monday });
  const house = setup();
  const first = house.start();
  const uri: Uri = await first.files.attach(home, ref, house.saved());
  const doc = await workspace.openTextDocument(uri);
  doc.type(render(house.saved().config).replace("Hall", "My edit"));
  assert.deepEqual(await editTimes(first), [monday]);

  // Auto Save keeps the draft an hour later, and once more without an edit.
  t.mock.timers.setTime(monday + hour);
  assert.ok(await doc.save());
  assert.deepEqual(await editTimes(first), [monday]);
  doc.dirty();
  assert.ok(await doc.save());
  assert.deepEqual(await editTimes(first), [monday]);

  // Another window, or this one after a reload, reads the same draft.
  t.mock.timers.setTime(monday + 2 * hour);
  const second = house.start();
  assert.deepEqual(await editTimes(second), [monday]);
  const [entry] = (await second.files.localChanges()).found;
  const reopened = await second.files.reopenLocal(entry);
  assert.deepEqual(await editTimes(second), [monday]);

  (reopened as unknown as typeof doc).type("alias: Another edit\n");
  assert.deepEqual(await editTimes(second), [monday + 2 * hour]);
});

test("typing that comes back after a window reload keeps its time", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: monday });
  const house = setup();
  const { uri, backup } = await typedThenReloaded(house);

  t.mock.timers.setTime(monday + 24 * hour);
  const second = house.start();
  const doc = workspace.document(uri, backup, true);
  await recovered(second.files, uri);
  assert.deepEqual(await editTimes(second), [monday]);
  assert.ok(await doc.save());
  assert.deepEqual(await editTimes(second), [monday]);
});

test("typing that comes back without a time has no time", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: monday });
  const house = setup();
  const { uri, backup } = await typedThenReloaded(house);
  for (const [key, value] of house.state)
    if (value && typeof value === "object" && "edited" in value) {
      const { edited: _, ...rest } = value;
      house.state.set(key, rest);
    }

  const second = house.start();
  const doc = workspace.document(uri, backup, true);
  await recovered(second.files, uri);
  assert.deepEqual(await editTimes(second), [undefined]);
  assert.ok(await doc.save());
  assert.deepEqual(await editTimes(second), [undefined]);
});

test("a new version from Home Assistant is not an edit", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: monday });
  const house = setup();
  const { files } = house.start();
  const uri: Uri = await files.attach(home, ref, house.saved());
  const doc = await workspace.openTextDocument(uri);
  await stored(files);
  const draft = files.lookup(uri)!;
  house.remoteEdit({ alias: "Changed elsewhere", triggers: [] });
  assert.ok(draft.receive(house.saved(), doc.getText(), false));
  await doc.revert();
  assert.equal(files.lastEdited(doc, draft), undefined);
});

test("only what somebody changed is a difference with a draft from before", async () => {
  const house = setup();
  const trigger = { trigger: "state", entity_id: "light.hall", to: "on" };
  house.remoteEdit({ alias: "Hall", triggers: [trigger] });
  const { files } = house.start();
  const uri: Uri = await files.attach(home, ref, house.saved());
  const doc = await workspace.openTextDocument(uri);
  assert.match(doc.getText(), /to: "on"/);
  const before = doc.getText().replace('"on"', "on");
  doc.type(before.replace("Hall", "My edit"));

  const read = (saved: Uri) =>
    workspace.comparisons.provideTextDocumentContent(saved);
  assert.equal(read(files.comparison(uri, house.saved())), before);
  // Next to another text, it is that one that counts.
  assert.equal(
    read(files.comparison(uri, house.saved(), 'triggers: [{to: "on"}]')),
    render(house.saved().config),
  );
});

test("undoing the typing in a draft from before leaves nothing changed", async () => {
  const house = setup();
  const trigger = { trigger: "state", entity_id: "light.hall", to: "on" };
  house.remoteEdit({ alias: "Hall", triggers: [trigger] });
  const { uri, backup } = await typedThenReloaded(house);
  const before = render(house.saved().config).replace('"on"', "on");

  const { files } = house.start();
  const doc = workspace.document(uri, before, false);
  doc.type(backup);
  await recovered(files, uri);
  await workspace.provider.readFile(uri);
  doc.back();
  assert.equal(files.lookup(uri)?.snapshot, undefined);
  assert.equal(files.lookup(uri)?.text, before);
});
