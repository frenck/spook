import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext, FileSystemProvider, Uri } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const state = {};
  export const commands={registerCommand(id,fn){state.handlers.set(id,fn)}};
  export class Uri {
    static from(parts) {return Object.assign(new Uri(),parts)}
    with(parts){return Uri.from({...this,...parts})}
    toString(){return this.scheme+"://"+this.authority+this.path+(this.query?"?"+this.query:"")+(this.fragment?"#"+this.fragment:"")}
  }
  export class TabInputText {constructor(uri){this.uri=uri}}
  export class Disposable {constructor(dispose){this.dispose=dispose}}
  export class MarkdownString {constructor(value){this.value=value}}
  export class EventEmitter {fire(items){state.events.push(...items)}}
  export const FilePermission={Readonly:1}, FileType={File:1}, FileChangeType={Changed:1,Deleted:3};
  export const FileSystemError={
    NoPermissions:message=>new Error(message),
    FileNotFound:()=>new Error("Not found"),
    Unavailable:message=> new Error(message)
  };
  export const workspace={
    isTrusted:true,
    registerFileSystemProvider(scheme,provider,options){Object.assign(state,{scheme,provider,options})},
    onDidCloseTextDocument(fn){state.close=fn},
    async openTextDocument(uri){
      const size=state.provider.stat(uri).size;
      const bytes=await state.provider.readFile(uri);
      return {uri,size,bytes};
    }
  };
  export const window={
    onDidChangeWindowState(fn){state.focus=fn},
    showQuickPick(items){return state.pick(items)},
    showInformationMessage(message){state.message=message},
    tabGroups:{all:[],async close(tabs){state.closed.push(...tabs);return true}},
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
const { registerSharedFiles } =
  await import("../../../src/editor/shared-files/provider.ts");
const { registerSharedBrowser } =
  await import("../../../src/editor/shared-files/browser.ts");
hooks.deregister();

const path = "themes/summer.yaml";
const other = "dashboards/bedroom.yaml";

function setup() {
  const { workspace, window, state } = mock;
  workspace.isTrusted = true;
  window.tabGroups.all = [{ tabs: [] }];
  Object.assign(state, {
    shown: [],
    events: [],
    closed: [],
    reads: [],
    read: () => "name: été",
  });
  const remote = {
    home: "https://example.test",
    client: {
      result: { capabilities: ["editor.shared_yaml"] },
      async request(command: string, payload: unknown) {
        state.reads.push({ command, payload });
        return { text: await state.read() };
      },
    },
  } as unknown as Remote;
  let active: Remote | undefined = remote;
  const files = registerSharedFiles(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => active,
  );
  files.update(remote);
  const provider: FileSystemProvider = state.provider;
  const shown = (): Uri => state.shown.at(-1).uri;
  return {
    state,
    remote,
    files,
    provider,
    shown,
    switchTo: (next?: Remote) => {
      active = next;
    },
  };
}

test("grants one selected file and rejects fabricated addresses, listings and modifications", async () => {
  const { files, remote, provider, state, shown } = setup();
  assert.equal(state.scheme, "spook-shared");
  assert.ok(state.options.isReadonly);
  await assert.rejects(files.open(remote, "themes/../secrets.yaml"));
  await files.open(remote, path);
  const uri = shown();
  assert.match(uri.authority, /^[a-f0-9-]{36}$/);
  assert.equal(uri.path, "/" + path);
  assert.equal(state.shown[0].size, Buffer.byteLength("name: été"));
  assert.equal(new TextDecoder().decode(state.shown[0].bytes), "name: été");
  for (const parts of [
    { path: "/" + other },
    { query: "x" },
    { fragment: "x" },
    { authority: "other" },
    { scheme: "file" },
  ]) {
    await assert.rejects(async () => provider.readFile(uri.with(parts)));
    assert.throws(() => provider.stat(uri.with(parts)));
  }
  assert.deepEqual(state.reads, [
    { command: "spook/editor/shared_yaml", payload: { path } },
  ]);
  assert.throws(() => provider.readDirectory(uri), /individual/);
  assert.throws(() => provider.createDirectory(uri), /read-only/);
  assert.throws(
    () =>
      provider.writeFile(uri, new Uint8Array(), {
        create: true,
        overwrite: true,
      }),
    /read-only/,
  );
  assert.throws(() => provider.delete(uri, { recursive: false }), /read-only/);
  assert.throws(
    () => provider.rename(uri, uri, { overwrite: false }),
    /read-only/,
  );
  state.close({ uri });
  assert.throws(() => provider.stat(uri));
});

test("refreshes selected documents, revoking only the exact affected tab on a failed read", async () => {
  const { files, remote, provider, state, shown } = setup();
  await files.open(remote, path);
  const first = shown();
  await files.open(remote, other);
  const second = shown();
  assert.equal(first.authority, second.authority);
  const previous = await provider.stat(first);
  files.update(remote);
  assert.deepEqual(state.closed, []);
  assert.deepEqual(state.events, []);
  files.refresh();
  assert.ok((await provider.stat(first)).mtime > previous.mtime);
  assert.deepEqual(state.events, [
    { type: 1, uri: first },
    { type: 1, uri: second },
  ]);
  state.read = () => {
    throw new Error("No longer shared");
  };
  await assert.rejects(async () => provider.readFile(first), /unavailable/);
  assert.equal(state.closed.length, 1);
  assert.equal(state.closed[0].input.uri, first);
  assert.deepEqual(state.events.at(-1), { type: 3, uri: first });
  assert.throws(() => provider.stat(first));
  assert.ok(provider.stat(second));
  files.update();
  assert.equal(state.closed.length, 2);
  assert.equal(state.closed[1].input.uri, second);
  assert.throws(() => provider.stat(second));
});

test("checks workspace trust and connected remote before and after a read", async () => {
  const { files, remote, state, switchTo, provider, shown } = setup();
  mock.workspace.isTrusted = false;
  await assert.rejects(files.open(remote, path), /Trust/);
  assert.equal(state.reads.length, 0);
  mock.workspace.isTrusted = true;
  await files.open(remote, path);
  const uri = shown();
  mock.workspace.isTrusted = false;
  await assert.rejects(async () => provider.readFile(uri), /Trust/);
  mock.workspace.isTrusted = true;
  let finish!: (value: string) => void;
  const waiting = new Promise<string>((resolve) => {
    finish = resolve;
  });
  state.read = () => waiting;
  const reading = provider.readFile(uri);
  const opening = files.open(remote, other);
  switchTo({ ...remote });
  finish("stale");
  await assert.rejects(async () => reading, /Reconnect/);
  await assert.rejects(opening, /Reconnect/);
  assert.equal(state.shown.length, 1);
});

test("a reconnect never reuses a grant, even for the same home", async () => {
  const { files, remote, state, provider, shown } = setup();
  await files.open(remote, path);
  const uri = shown();
  const reading = provider.readFile(uri);
  files.update();
  files.update(remote);
  await assert.rejects(async () => reading);
  await files.open(remote, path);
  assert.notEqual(uri.authority, shown().authority);
  assert.throws(() => provider.stat(uri));
  assert.equal(state.closed.length, 1);
});

test("a late failed read cannot revoke the refreshed file", async () => {
  const { files, remote, state, provider, shown } = setup();
  await files.open(remote, path);
  const uri = shown();
  state.read = () => {
    throw new Error("Old request");
  };
  const reading = provider.readFile(uri);
  files.refresh();
  state.read = () => "name: autumn";
  await assert.rejects(async () => reading);
  assert.deepEqual(state.closed, []);
  assert.equal(
    new TextDecoder().decode(await provider.readFile(uri)),
    "name: autumn",
  );
});

test("browsing reads only on request, and only the selected home and file", async () => {
  const { state, remote } = setup();
  state.handlers = new Map();
  let connected: Remote | undefined = remote;
  const update = registerSharedBrowser(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => connected,
  );
  update(remote);
  const browse = state.handlers.get("spook.openSharedYaml");
  mock.workspace.isTrusted = false;
  await browse();
  assert.equal(state.reads.length, 0);
  mock.workspace.isTrusted = true;
  remote.client.request = async <T>(
    _command: string,
    fields?: Record<string, unknown>,
  ) => {
    state.reads.push(fields);
    return (
      fields?.path ? { text: "Name: {}" } : { files: [path, other] }
    ) as T;
  };
  state.pick = () => undefined;
  await browse();
  assert.deepEqual(state.reads, [{}]);
  state.pick = () => {
    connected = undefined;
    return { path };
  };
  await browse();
  assert.equal(state.shown.length, 0);
  connected = remote;
  state.pick = (rows: { path: string }[]) =>
    rows.find((item) => item.path === path);
  await browse();
  assert.deepEqual(state.reads, [{}, {}, {}, { path }]);
  assert.equal(state.shown[0].uri.path, "/" + path);
  state.focus({ focused: true });
  assert.equal(state.events.at(-1)?.type, mock.FileChangeType.Changed);
  update();
  assert.equal(state.closed.length, 1);
});
