// A rejected first save must not overwrite newer staged edits of a reopened tab.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { noSummary } from "../summary/none.ts";
import type { ExtensionContext } from "vscode";
import type {
  EditorAPI,
  ManagedDocument,
} from "../../../src/editor/drafts/draft.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
export const commands={executeCommand(){}},languages={async setTextDocumentLanguage(doc){return doc}},
  FileType={File:1},FileChangeType={Changed:1},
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
  toString(){return this.scheme+"://"+this.authority+this.path}
}
export const window={registerFileDecorationProvider(){},
  showWarningMessage(message){this.messages.push(message)},
  showInformationMessage(message){this.messages.push(message)},
  setStatusBarMessage(message){this.messages.push(message)},messages:[]};
export const workspace={
  registerFileSystemProvider(scheme,provider){this.provider=provider;this.textDocuments=[]},
  registerTextDocumentContentProvider(){},
  onDidOpenTextDocument(listener){this.opened=listener},
  onDidSaveTextDocument(){},
  onDidChangeTextDocument(listener){this.typed=listener},onDidCloseTextDocument(listener){this.closed=listener},
  document(uri,text,isDirty){
    const provider=()=>this.provider;
    const doc={uri,languageId:"spook-yaml",version:1,isClosed:false,isDirty,getText:()=>text,
      type:(next)=>{text=next;doc.version++;doc.isDirty=true;this.typed({document:doc,contentChanges:[{}]})},
      async save(){
        // FileService.validateWriteFile: a newer file of the same size passes.
        const stat=await provider().stat(uri);
        if(this.meta&&this.meta.mtime<stat.mtime&&this.meta.size!==stat.size) return false;
        await provider().writeFile(uri,new TextEncoder().encode(text),{create:true,overwrite:true});
        this.isDirty=false;return true}};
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
const { workspace } = await import(stub);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: stub, shortCircuit: true } : next(name, context),
});
const { registerFiles } =
  await import("../../../src/editor/workspace/draft-files.ts");
const { firstSave } = await import("../../../src/editor/drafts/first-save.ts");
const { draftEdits } =
  await import("../../../src/editor/drafts/save-editor.ts");
hooks.deregister();

const home = "https://house.example/";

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
    globalState: memento,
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
    api,
    remoteEdit(config: ManagedDocument["config"]) {
      saved = { ...saved, revision: "r2", config };
    },
    saved: () => saved,
  };
}

test("a rejected creation keeps newer edits staged in the reopened tab", async () => {
  const house = setup();
  const { files } = house.start();
  const first = "alias: Hall\ntriggers: []\nactions: []\n";
  const doc: any = await files.openNew(home, "automation", first);
  await new Promise((done) => setTimeout(done, 20));
  const draft = files.lookup(doc.uri)!;

  let reject!: (error: Error) => void;
  const remote = {
    home,
    address: home,
    client: {
      result: {
        capabilities: [
          "automation.open",
          "automation.create",
          "automation.save",
        ],
      },
      request: () =>
        new Promise((_, no) => {
          reject = no;
        }),
    },
  };
  // save() in save-editor.ts: persist is bound to the tab and its draft.
  const saving = firstSave({
    draft,
    remote: remote as never,
    submitted: first,
    current: () => true,
    persist: () => files.persist(doc.uri, draft),
    rejected: () => files.creationRejected(doc.uri, draft),
  });
  saving.catch(() => {});
  await new Promise((done) => setTimeout(done, 20));

  // Close the tab while Home Assistant is busy, reopen it from Local Drafts, edit, Ctrl+S.
  doc.isClosed = true;
  workspace.textDocuments = [];
  workspace.closed(doc);
  const { found } = await files.localChanges();
  const again: any = await files.reopenLocal(found[0]);
  const newer = first.replace("Hall", "Hall with an hour of work");
  again.type(newer);
  assert.ok(await again.save());

  reject(Object.assign(new Error("Invalid"), { code: "invalid_config" }));
  await assert.rejects(saving, /Invalid/);

  // Window reload. The tab was clean, so only the recovery copy remains.
  const next = house.start();
  const restored = await workspace.openTextDocument(doc.uri);
  assert.ok(next.files.lookup(doc.uri));
  assert.equal(restored.getText(), newer);
});
