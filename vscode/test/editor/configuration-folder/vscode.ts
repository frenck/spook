// The part of VS Code the configuration folder needs, and the window of it.
import { registerHooks } from "node:module";

import type { ExtensionContext, Uri } from "vscode";

import type { Away } from "../../../src/connection/away.ts";
import type { Remote } from "../../../src/connection/session.ts";
import type { fakeHome } from "./home.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  import {AsyncLocalStorage} from "node:async_hooks";
  export const state={}, said=new AsyncLocalStorage();
  export const StatusBarAlignment={Left:1}, UIKind={Desktop:1,Web:2}, env={uiKind:1,language:"en",openExternal:async uri=>(state.opened.push(uri.toString()),true)};
  export const ProgressLocation={Notification:15,Window:10}, QuickPickItemKind={Separator:-1,Default:0};
  export const FilePermission={Readonly:1}, FileType={File:1,Directory:2,SymbolicLink:64}, FileChangeType={Changed:1,Created:2,Deleted:3};
  export const extensions={getExtension(){}};
  export const l10n={t:(text,...args)=>text.replace(/\\{(\\d+)\\}/g,(_,n)=>args[n])};
  export class Uri {
    static joinPath(root,...paths){return root.with({path:[root.path,...paths].join("/").replace(/\\/+/g,"/")})}
    static from(parts){return Object.assign(new Uri(),{authority:"",path:"",query:"",fragment:""},parts)}
    static parse(text){const url=new URL(text);return Uri.from({scheme:url.protocol.slice(0,-1),authority:decodeURIComponent(url.host),path:decodeURIComponent(url.pathname),query:url.search.slice(1),fragment:url.hash.slice(1)})}
    with(parts){return Uri.from({...this,...parts})}
    toString(){return this.scheme+"://"+encodeURIComponent(this.authority.toLowerCase())+encodeURI(this.path)+(this.query?"?"+this.query:"")+(this.fragment?"#"+this.fragment:"")}
  }
  export class TabInputTextDiff {constructor(original,modified){Object.assign(this,{original,modified})}}
  export class TabInputText {constructor(uri){this.uri=uri}}
  export class TabInputCustom {constructor(uri,viewType){Object.assign(this,{uri,viewType})}}
  export class TabInputWebview {constructor(viewType){this.viewType=viewType}}
  export const TextDocumentSaveReason={Manual:1,AfterDelay:2,FocusOut:3};
  export class ThemeColor {constructor(id){this.id=id}}
  export class FileDecoration {constructor(badge,tooltip,color){Object.assign(this,{badge,tooltip,color})}}
  export class MarkdownString {constructor(value){this.value=value}}
  export class CancellationError extends Error {constructor(){super("Canceled")}}
  export class Range {constructor(...at){const [start,end]=at.length===4?[{line:at[0],character:at[1]},{line:at[2],character:at[3]}]:at;Object.assign(this,{start,end})}}
  export class WorkspaceEdit {edits=[];replace(uri,{start,end},text,metadata){this.edits.push({uri,start,end,text,metadata})}}
  export class Disposable {constructor(dispose){this.dispose=dispose}}
  export class EventEmitter {
    listeners=new Set();
    event=fn=>{this.listeners.add(fn);return new Disposable(()=>this.listeners.delete(fn))};
    fire(value){for(const fn of this.listeners) fn(value)}
    dispose(){this.listeners.clear()}
  }
  const told=code=>value=>Object.assign(new Error(String(value??code)),{code});
  export const FileSystemError=Object.fromEntries(["FileNotFound","FileExists","FileNotADirectory","FileIsADirectory","NoPermissions","Unavailable"].map(code=>[code,told(code)]));
  const on=name=>fn=>{(state.handlers[name]??=[]).push(fn);return new Disposable(()=>{})};
  export const commands={async executeCommand(id,...args){state.commands.push([id,...args])},registerCommand(id,fn){state.handlers[id]=fn;return new Disposable(()=>{})}};
  export const workspace={
    isTrusted:true,textDocuments:[],workspaceFolders:[],
    getConfiguration(section){return {get:(key,fallback)=>state.settings[section+"."+key]??fallback}},
    getWorkspaceFolder(uri){return this.workspaceFolders.find(folder=>uri.toString().startsWith(folder.uri.toString()))},
    updateWorkspaceFolders(at,gone,...added){state.added.push(...added);return state.adds??true},
    registerFileSystemProvider(scheme,provider,options){Object.assign(state,{scheme,provider,options});return new Disposable(()=>{})},
    onDidChangeConfiguration:on("settings"),onDidChangeTextDocument:on("change"),onDidOpenTextDocument:on("open"),
    onWillSaveTextDocument:on("saving"),onDidSaveTextDocument:on("save"),
    onWillDeleteFiles:on("deleting"),onWillCreateFiles:on("creating"),onWillRenameFiles:on("renaming"),
    applyEdit:({edits})=>state.edit(edits),
    async encode(text,{encoding}){if(encoding!=="windows1252") throw new Error("Unknown");return Uint8Array.from(text,letter=>letter.charCodeAt(0)<256?letter.charCodeAt(0):63)},
    async decode(bytes,{encoding}){return new TextDecoder(encoding.replace("windows","windows-")).decode(bytes)},
    onDidCloseTextDocument:on("close"),onDidChangeWorkspaceFolders:on("folders"),onDidGrantWorkspaceTrust:on("trust"),
  };
  const say=kind=>async(message,...rest)=>{(said.getStore()??state.messages).push({kind,message,rest});return state.answer?.(message,rest)};
  export const window={
    state:{focused:true},
    createTreeView(){return state.notice={dispose(){}}},
    createStatusBarItem(){return {show(){},hide(){},dispose(){}}},
    registerFileDecorationProvider(provider){state.decorations=provider;return new Disposable(()=>{})},
    onDidChangeActiveTextEditor:on("editor"),onDidChangeWindowState:on("focus"),
    showInformationMessage:say("information"),showWarningMessage:say("warning"),showErrorMessage:say("error"),
    async withProgress(options,work){
      const progress={options,reports:[]};state.progress.push(progress);
      await work({report:value=>progress.reports.push(value)},{onCancellationRequested:fn=>{progress.cancel=fn}});
      progress.done=true;
    },
    tabGroups:{all:[],async close(tabs){state.closed.push(...tabs);return true}},
  };
`);

export const mock = await import(api);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "vscode") return { shortCircuit: true, url: api };
    return next(specifier, context);
  },
});
const { registerConfigurationFolders } =
  await import("../../../src/editor/configuration-folder/register.ts");
export const { openConfigurationFolder } =
  await import("../../../src/editor/configuration-folder/open.ts");
export const { configurationHome, configurationRoot } =
  await import("../../../src/editor/workspace/home-workspace.ts");
export const { folderRows, largeFolders, searchConfigurationFolder } =
  await import("../../../src/editor/search/folder-search.ts");
hooks.deregister();

export type Doc = {
  uri: Uri;
  text: string;
  version: number;
  isDirty: boolean;
  isClosed: boolean;
  encoding: string;
  getText(): string;
  readonly lineCount: number;
  lineAt(line: number): { text: string };
};
type Place = { line: number; character: number };
type Edit = {
  uri: Uri;
  start: Place;
  end: Place;
  text: string;
  metadata?: { label: string; needsConfirmation: boolean };
};

export const overwrite = { create: true, overwrite: true };
export const settle = (delay = 10) =>
  new Promise((resolve) => setTimeout(resolve, delay));

// One window. With the same stored values it is that window after a reload.
export function openWindow(
  server: ReturnType<typeof fakeHome>,
  {
    stored = new Map<string, unknown>(),
    bound = new Map<string, unknown>(),
    mounted = true,
    connected = true,
    // Nobody opened a configuration folder on this computer before.
    first = false,
  } = {},
) {
  const { state, said, window, workspace } = mock;
  // A window can still say something after its test, like which files did not
  // arrive. That is no message of the next window.
  const messages: unknown[] = [];
  said.enterWith(messages);
  Object.assign(state, {
    handlers: {},
    commands: [],
    messages,
    progress: [],
    closed: [],
    opened: [],
    added: [],
    answer: undefined,
    adds: undefined,
    settings: {},
    connected: [],
  });
  Object.assign(workspace, {
    isTrusted: true,
    textDocuments: [],
    workspaceFolders: [],
  });
  window.tabGroups.all = [];
  window.state.focused = true;

  if (!first) bound.set("spook.configurationFolderTold", true);
  const memento = (values: Map<string, unknown>) => ({
    get: (key: string, fallback?: unknown) => values.get(key) ?? fallback,
    update: async (key: string, value: unknown) => void values.set(key, value),
  });
  const context = {
    subscriptions: [],
    globalState: memento(bound),
    workspaceState: memento(stored),
  } as unknown as ExtensionContext;

  let current: Remote | undefined = connected ? server.connect() : undefined;
  const root = configurationRoot(context, server.connect());
  if (mounted)
    workspace.workspaceFolders = [{ uri: root, name: "Canal House" }];

  const events: { type: number; uri: Uri }[] = [];
  const folders = registerConfigurationFolders(
    context,
    () => current,
    undefined,
    async (home) => void state.connected.push(home),
    (changes) => events.push(...changes),
  );
  folders.update(current);
  state.edit = async ([{ uri, start, end, text, metadata }]: Edit[]) => {
    const doc: Doc = workspace.textDocuments.find(
      (doc: Doc) => doc.uri.toString() === uri.toString(),
    );
    const { version } = doc;
    await settle(0);
    // VS Code refuses an edit of text that changed in the meantime.
    if (doc.version !== version) return false;

    const offset = ({ line, character }: Place) =>
      doc.text.split("\n").slice(0, line).join("\n").length +
      (line ? 1 : 0) +
      character;
    const [from, to] = [offset(start), offset(end)];
    // It leaves out an edit that changes nothing, unless it has a label.
    if (!metadata && doc.text.slice(from, to) === text) return true;
    doc.text = doc.text.slice(0, from) + text + doc.text.slice(to);
    doc.isDirty = true;
    doc.version++;
    tell("change", { document: doc });
    return true;
  };

  const tell = (name: string, value?: unknown) => {
    for (const listen of state.handlers[name] ?? []) listen(value);
  };

  return {
    state,
    window,
    workspace,
    context,
    folders,
    events,
    stored,
    bound,
    root,
    provider: state.provider,
    at: (path: string): Uri => mock.Uri.joinPath(root, path),
    get remote() {
      return current!;
    },
    waitsFor: () =>
      state.commands.findLast(
        ([, key]: string[]) => key === "spook.configurationFolderWaitsFor",
      )?.[2],
    messages: () =>
      state.messages.map(({ message }: { message: string }) => message),

    open(path: string, text: string, isDirty = false): Doc {
      const doc: Doc = {
        uri: mock.Uri.joinPath(root, path),
        text,
        version: 1,
        isDirty,
        isClosed: false,
        encoding: "utf8",
        getText() {
          return this.text;
        },
        get lineCount() {
          return this.text.split("\n").length;
        },
        lineAt(line) {
          return { text: this.text.split("\n")[line] };
        },
      };
      workspace.textDocuments.push(doc);
      tell("open", doc);
      return doc;
    },
    show(doc: Doc, text: string, isDirty = true) {
      const version = doc.version + (doc.text === text ? 0 : 1);
      Object.assign(doc, { text, isDirty, version });
      tell("change", { document: doc });
    },
    // What VS Code does before it deletes a file, moves or copies one over it,
    // or puts an upload there: it says so, and then stops calling the text in
    // the editor unsaved. The question it asked does not mention that text.
    async over(
      path: string,
      work: () => Promise<unknown>,
      announce = "deleting",
    ) {
      const uri = mock.Uri.joinPath(root, path);
      tell(announce, {
        files: announce === "renaming" ? [{ newUri: uri }] : [uri],
      });
      for (const doc of workspace.textDocuments as Doc[]) {
        const below = (doc.uri.path + "/").startsWith(uri.path + "/");
        if (!below || !doc.isDirty) continue;
        doc.isDirty = false;
        tell("change", { document: doc });
      }
      await state.provider.delete(uri, { recursive: true });
      await work();
    },
    close(doc: Doc) {
      doc.isClosed = true;
      workspace.textDocuments = workspace.textDocuments.filter(
        (other: Doc) => other !== doc,
      );
      tell("close", doc);
    },
    // VS Code compares them side by side, with a document of its own.
    compare(doc: Doc, text: string) {
      const original = {
        ...doc,
        uri: doc.uri.with({ scheme: "conflictResolution", query: "{}" }),
        text,
        isDirty: false,
      };
      workspace.textDocuments.push(original);
      const input = new mock.TabInputTextDiff(original.uri, doc.uri);
      window.tabGroups.all = [{ tabs: [{ input, isActive: true }] }];
      return original;
    },
    async save(
      doc: Doc,
      bytes = new TextEncoder().encode(doc.text),
      reason = mock.TextDocumentSaveReason.Manual,
    ) {
      tell("saving", { document: doc, reason });
      await state.provider.writeFile(doc.uri, bytes, overwrite);
      doc.isDirty = false;
      tell("change", { document: doc });
      tell("save", doc);
    },
    focus(focused: boolean) {
      window.state.focused = focused;
      tell("focus", { focused });
    },
    // Without an away the home is gone for good: signed out, or another one.
    disconnect(state?: Away["state"]) {
      current = undefined;
      folders.update(
        undefined,
        state && {
          home: server.home,
          name: "Canal House",
          since: 0,
          state,
        },
      );
    },
    reconnect(remote = server.connect()) {
      current = remote;
      folders.update(remote);
    },
  };
}
