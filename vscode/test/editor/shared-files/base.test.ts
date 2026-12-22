// Real configuration provider against the vscode stub of provider.test.ts.
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const state = {};
  export const StatusBarAlignment={Left:1};
  export const env={uiKind:1}, UIKind={Desktop:1};
  export const commands={registerCommand(id,fn){state.handlers.set(id,fn)}};
  export class Uri {
    static joinPath(root,path){return root.with({path:root.path+"/"+path})}
    static from(parts) {return Object.assign(new Uri(),parts)}
    with(parts){return Uri.from({...this,...parts})}
    toString(){return this.scheme+"://"+this.authority+this.path+(this.query?"?"+this.query:"")+(this.fragment?"#"+this.fragment:"")}
  }
  export class TabInputTextDiff {constructor(original,modified){Object.assign(this,{original,modified})}}
  export class TabInputText {constructor(uri){this.uri=uri}}
  export class Disposable {constructor(dispose){this.dispose=dispose}}
  export class MarkdownString {constructor(value){this.value=value}}
  export class EventEmitter {
    event(fn){this.listener=fn; return new Disposable(()=>this.listener=undefined)}
    fire(items){state.events.push(...items); this.listener?.(items)}
  }
  export const FilePermission={Readonly:1}, FileType={File:1,Directory:2}, FileChangeType={Changed:1,Created:2,Deleted:3};
  export const FileSystemError={
    NoPermissions:message=>new Error(message),
    FileNotFound:()=>new Error("Not found"),
    Unavailable:message=> new Error(message)
  };
  export const workspace={
    isTrusted:true,
    getConfiguration(){return {get:(key,fallback)=>state[key]??fallback}},
    getWorkspaceFolder(){return this.workspaceFolders[0]},
    onDidChangeConfiguration(fn){state.settings=()=>fn({affectsConfiguration:()=>true})},
    registerFileSystemProvider(scheme,provider,options){Object.assign(state,{scheme,provider,options})},
    onDidChangeTextDocument(fn){state.change=fn},
    onDidOpenTextDocument(fn){state.open=fn},
    onDidSaveTextDocument(fn){state.saved=fn},
    onDidCloseTextDocument(fn){state.close=fn},
    async openTextDocument(uri){
      const size=state.provider.stat(uri).size;
      const bytes=await state.provider.readFile(uri);
      return {uri,size,bytes};
    }
  };
  export const window={
    createStatusBarItem(){return state.status={visible:false,show(){this.visible=true},hide(){this.visible=false},dispose(){}}},
    onDidChangeActiveTextEditor(fn){state.activate=uri=>{this.activeTextEditor=uri?{document:{uri}}:undefined;fn()}},
    onDidChangeWindowState(fn){state.focus=fn},
    showQuickPick(items){return state.pick(items)},
    showInformationMessage(message){state.message=message},
    tabGroups:{all:[],onDidChangeTabs(fn){state.tabs=fn},async close(tabs){
      state.closed.push(...tabs);
      for(const group of this.all) group.tabs=group.tabs.filter(tab=>!tabs.includes(tab));
      return true
    }},
    async showTextDocument(doc){
      state.shown.push(doc);
      this.tabGroups.all[0].tabs.push({input:new TabInputText(doc.uri)});
    }
  };
`);
const mock = await import(api);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "vscode") return { shortCircuit: true, url: api };
    return next(specifier, context);
  },
});
const { registerConfigurationFiles } =
  await import("../../../src/editor/shared-files/configuration.ts");
hooks.deregister();

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const bytes = (text: string) => new TextEncoder().encode(text);
const home = "https://example.test/";

function start(
  server: { text: string; gone?: boolean },
  stored = new Map<string, unknown>(),
) {
  const { workspace, Uri, state, window } = mock;
  const root = Uri.from({
    scheme: "spook-config",
    authority: "home-test",
    path: "/x/config",
  });
  workspace.workspaceFolders = [{ uri: root }];
  workspace.textDocuments = [];
  workspace.isTrusted = true;
  window.tabGroups.all = [];
  state.events = [];
  const context = {
    subscriptions: [],
    globalState: { get: () => [{ home, uri: root.toString() }] },
    workspaceState: {
      get: (key: string) => stored.get(key),
      update: async (key: string, value: unknown) =>
        void stored.set(key, value),
    },
  } as unknown as ExtensionContext;
  const remote = {
    home,
    client: {
      result: { capabilities: ["editor.configuration_files"] },
      async request(
        _: string,
        payload: {
          path?: string;
          save?: { revision: string; text: string };
          change?: { create: string };
        },
      ) {
        const files = server.gone ? [] : ["packages/hall.yaml"];
        if (!payload.path)
          return { files, writable: files, managed_directories: ["packages"] };
        if (payload.change) {
          server.text = payload.change.create;
          server.gone = false;
          return { revision: sha(server.text) };
        }
        if (server.gone)
          throw Object.assign(new Error(), { code: "not_found" });
        if (!payload.save) return { text: server.text };
        // save_workspace in writing/shared_yaml.py compares the exact bytes.
        if (payload.save.revision !== sha(server.text))
          throw Object.assign(new Error(), { code: "conflict" });
        server.text = payload.save.text;
        return { revision: sha(server.text) };
      },
    },
  } as unknown as Remote;
  registerConfigurationFiles(context, () => remote)(remote);
  return {
    state,
    workspace,
    provider: state.provider,
    file: Uri.joinPath(root, "packages/hall.yaml"),
  };
}

// Type in the file, then start again with the same storage. VS Code brings back
// the typing from its own backup, without a readFile.
async function reloaded(server: { text: string }) {
  const stored = new Map<string, unknown>();
  const first = start(server, stored);
  await first.provider.readFile(first.file);
  first.state.change({
    document: { uri: first.file, isDirty: true, getText: () => "a: 2\n" },
  });
  const next = start(server, stored);
  next.workspace.textDocuments = [
    { uri: next.file, isDirty: true, version: 1, getText: () => "a: 2\n" },
  ];
  return { ...next, stored };
}
const overwrite = { create: true, overwrite: true };

test("unsaved typing in a shared file can be saved after a window reload", async () => {
  const server = { text: "a: 1\n" };
  const { provider, file } = await reloaded(server);
  // A newer time than the backup would make VS Code refuse the save.
  assert.equal((await provider.stat(file)).mtime, 0);
  await provider.readFile(file); // The project index reads it too.
  await provider.writeFile(file, bytes("a: 2\n"), overwrite);
  assert.equal(server.text, "a: 2\n");
});

test("a change in Home Assistant during the reload is still a conflict", async () => {
  const server = { text: "a: 1\n" };
  const { provider, file } = await reloaded(server);
  server.text = "a: 3\n";
  await provider.readFile(file);
  await assert.rejects(
    async () => provider.writeFile(file, bytes("a: 2\n"), overwrite),
    /changed in Home Assistant/,
  );
  assert.equal(server.text, "a: 3\n");
});

const editor = (uri: unknown, text: string, isDirty: boolean) => ({
  uri,
  isDirty,
  version: 1,
  text,
  getText() {
    return this.text;
  },
});

test("the project index reading first does not decide what the typing started from", async () => {
  const server = { text: "at: 07:00\n" };
  const stored = new Map<string, unknown>();
  const typed = "at: 07:00\nmine: 1\n";
  const first = start(server, stored);
  await first.provider.readFile(first.file);
  first.state.change({ document: editor(first.file, typed, true) });

  server.text = "at: 08:00\n";
  const next = start(server, stored);
  await next.provider.readFile(next.file);
  // The text comes back first. VS Code marks it as unsaved right after.
  const doc = editor(next.file, typed, false);
  next.workspace.textDocuments = [doc];
  next.state.open(doc);
  doc.isDirty = true;
  next.state.change({ document: doc });

  // The second reload trusts what the first one stored.
  const last = start(server, stored);
  last.workspace.textDocuments = [editor(last.file, typed, true)];
  await assert.rejects(
    async () => last.provider.writeFile(last.file, bytes(typed), overwrite),
    /changed in Home Assistant/,
  );
  assert.equal(server.text, "at: 08:00\n");
});

test("an old base does not outlive the typing it was for", async () => {
  const server = { text: "a: 1\n" };
  const { stored, ...next } = await reloaded(server);
  // The window closed without saving. The file now opens as it is.
  next.workspace.textDocuments = [];
  server.text = "a: 3\n";
  await next.provider.readFile(next.file);
  const doc = editor(next.file, server.text, false);
  next.workspace.textDocuments = [doc];
  next.state.open(doc);
  assert.deepEqual([...stored.values()].filter(Boolean), []);

  Object.assign(doc, { text: "a: 4\n", isDirty: true });
  next.state.change({ document: doc });
  await next.provider.writeFile(next.file, bytes(doc.text), overwrite);
  assert.equal(server.text, "a: 4\n");
});

test("a file deleted in Home Assistant can be saved again from its open tab", async (t) => {
  const server = { text: "a: 1\n", gone: false };
  const { state, provider, file, workspace } = start(server);
  const watching = provider.watch(file, { recursive: false });
  t.after(() => watching.dispose());
  await provider.readFile(file);
  await provider.stat(file);
  const doc = editor(file, "a: 2\n", true);
  workspace.textDocuments = [doc];
  state.change({ document: doc });
  await provider.writeFile(file, bytes(doc.text), overwrite);
  doc.isDirty = false;
  state.change({ document: doc });

  server.gone = true;
  state.focus({ focused: false });
  state.focus({ focused: true });
  await new Promise((done) => setTimeout(done, 50));
  assert.ok(state.events.some(({ type }: { type: number }) => type === 3));

  Object.assign(doc, { text: "a: 3\n", isDirty: true });
  state.change({ document: doc });
  await provider.writeFile(file, bytes(doc.text), overwrite);
  assert.deepEqual(server, { text: "a: 3\n", gone: false });
});

test("typing right after Revert File starts from what the revert showed", async () => {
  const server = { text: "a: 1\n" };
  const { state, provider, file, workspace } = start(server);
  await provider.readFile(file);
  const doc = editor(file, "a: 2\n", true);
  workspace.textDocuments = [doc];
  state.change({ document: doc });
  server.text = "b: 9\n";
  const save = async () => provider.writeFile(file, bytes(doc.text), overwrite);
  await assert.rejects(save, /changed in Home Assistant/);

  // The revert reads while the document still counts as unsaved.
  doc.text = new TextDecoder().decode(await provider.readFile(file));
  doc.isDirty = false;
  state.change({ document: doc });
  Object.assign(doc, { text: "b: 9\nmine: 1\n", isDirty: true });
  state.change({ document: doc });
  await save();
  assert.equal(server.text, "b: 9\nmine: 1\n");
});

for (const [name, before, after, shown] of [
  ["plain", "a: 1\n", "a: 2\n", "a: 2\n"],
  ["BOM", "\ufeffa: 1\n", "\ufeffa: 2\n", "a: 2\n"],
  [
    "mixed line endings",
    "a: 1\r\nb: 1\nc: 1\n",
    "a: 2\r\nb: 1\nc: 1\n",
    "a: 2\nb: 1\nc: 1\n",
  ],
])
  test(`edit after VS Code reloaded an external change: ${name}`, async () => {
    const server = { text: before };
    const { state, workspace, provider, file } = start(server);
    await provider.readFile(file);
    const normal = before.replace("\ufeff", "").replaceAll("\r\n", "\n");
    const doc = {
      uri: file,
      isDirty: false,
      isClosed: false,
      version: 1,
      getText: () => normal,
    };
    workspace.textDocuments = [doc];

    // Changed outside VS Code. The clean editor reloads it and shows the new text.
    server.text = after;
    await provider.readFile(file);
    doc.version++;
    doc.getText = () => shown;
    state.change({ document: doc });
    await new Promise((done) => setTimeout(done, 20));

    doc.isDirty = true;
    const bom = after.startsWith("\ufeff") ? "\ufeff" : "";
    await provider.writeFile(file, bytes(bom + shown + "mine: 1\n"), {
      create: true,
      overwrite: true,
    });
    assert.match(server.text, /mine/);
  });

test("an undo during a save shows what Home Assistant really has", async () => {
  const server = { text: "a: 1\n" };
  const { state, provider, file, workspace } = start(server);
  await provider.readFile(file);
  const doc = editor(file, "a: 2\n", true);
  workspace.textDocuments = [doc];
  state.change({ document: doc });

  // VS Code calls the earlier text saved, while the newer one is on its way.
  const saving = provider.writeFile(file, bytes(doc.text), overwrite);
  Object.assign(doc, { text: "a: 1\n", isDirty: false });
  state.change({ document: doc });
  await saving;
  const { mtime } = await provider.stat(file);
  state.events.length = 0;
  state.saved(doc);
  assert.deepEqual(state.events, [{ type: 1, uri: file }]);
  assert.ok((await provider.stat(file)).mtime > mtime);

  // The clean editor reads the file again, and the next edit is a normal one.
  doc.text = new TextDecoder().decode(await provider.readFile(file));
  state.change({ document: doc });
  assert.equal(doc.text, "a: 2\n");
  Object.assign(doc, { text: "a: 3\n", isDirty: true });
  state.change({ document: doc });
  await provider.writeFile(file, bytes(doc.text), overwrite);
  assert.equal(server.text, "a: 3\n");

  // An ordinary save has nothing to read again.
  doc.isDirty = false;
  state.events.length = 0;
  state.saved(doc);
  assert.deepEqual(state.events, []);
});
