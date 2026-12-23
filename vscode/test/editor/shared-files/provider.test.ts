import { createHash } from "node:crypto";
import { setImmediate as flush } from "node:timers/promises";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import type { ExtensionContext, FileSystemProvider, Uri } from "vscode";
import type { Away } from "../../../src/connection/away.ts";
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
const { registerSharedFiles } =
  await import("../../../src/editor/shared-files/provider.ts");
const { registerSharedBrowser } =
  await import("../../../src/editor/shared-files/browser.ts");
const { registerConfigurationFiles } =
  await import("../../../src/editor/shared-files/configuration.ts");
hooks.deregister();

const path = "themes/summer.yaml";
const other = "dashboards/bedroom.yaml";

const away = (state: Away["state"], home = "https://example.test"): Away => ({
  home,
  name: "Canal House",
  since: 0,
  state,
});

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
  assert.ok(provider.stat(uri), "a language change keeps the tab open");
  const closed = mock.window.tabGroups.all[0].tabs.splice(0);
  state.tabs({ closed });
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
    throw Object.assign(new Error("No longer shared"), { code: "not_found" });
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

test("a drop keeps the tab and its text, and reads it again when the same home is back", async () => {
  const { files, remote, state, provider, shown, switchTo } = setup();
  await files.open(remote, path);
  const uri = shown();
  switchTo();
  files.update(undefined, away("reconnecting"));
  // The retry telling how it goes is not a goodbye either.
  files.update(undefined, away("unanswered"));
  assert.deepEqual(state.closed, []);
  assert.deepEqual(state.events, []);
  await assert.rejects(
    async () => provider.readFile(uri),
    /Canal House is not connected/,
  );
  assert.equal(state.reads.length, 1);

  const back = { ...remote };
  switchTo(back);
  files.update(back);
  assert.deepEqual(state.closed, []);
  assert.deepEqual(state.events, [{ type: 1, uri }]);
  state.read = () => "name: autumn";
  assert.equal(
    new TextDecoder().decode(await provider.readFile(uri)),
    "name: autumn",
  );
});

for (const [how, next] of [
  ["a goodbye", undefined],
  ["another home", "https://other.test"],
] as const) {
  test(`${how} closes shared files, also while their home is away`, async () => {
    const { files, remote, state, provider, shown, switchTo } = setup();
    await files.open(remote, path);
    const uri = shown();
    switchTo();
    files.update(undefined, away("reconnecting"));
    const other = next && { ...remote, home: next };
    switchTo(other);
    files.update(other);
    assert.equal(state.closed.length, 1);
    assert.deepEqual(state.events, [{ type: 3, uri }]);
    assert.throws(() => provider.stat(uri));
  });
}

test("a transient failure keeps the grant and concurrent refreshes share the read", async () => {
  const { files, remote, state, provider, shown } = setup();
  await files.open(remote, path);
  const uri = shown();
  state.read = () => {
    throw new Error("Old request");
  };
  const reading = provider.readFile(uri);
  const duplicate = provider.readFile(uri);
  files.refresh();
  files.refresh();
  assert.equal(state.events.length, 0);
  assert.equal(state.reads.length, 2);
  await assert.rejects(async () => duplicate);
  state.read = () => "name: autumn";
  await assert.rejects(async () => reading);
  assert.equal(state.events.length, 1);
  assert.deepEqual(state.closed, []);
  assert.equal(
    new TextDecoder().decode(await provider.readFile(uri)),
    "name: autumn",
  );
});

test("browsing reads only on request, and only the selected home and file", async (t) => {
  mockPolling(t);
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
  t.mock.timers.tick(100);
  state.focus({ focused: false });
  state.focus({ focused: true });
  t.mock.timers.tick(250);
  assert.deepEqual(state.events, []);
  t.mock.timers.tick(100);
  assert.equal(state.events.length, 1);
  assert.equal(state.events.at(-1)?.type, mock.FileChangeType.Changed);
  update();
  assert.equal(state.closed.length, 1);
});

test("an update closes restored shared tabs on either side of a diff without any grants", () => {
  const { files, remote, state } = setup();
  const uri = mock.Uri.from({
    scheme: "spook-shared",
    authority: crypto.randomUUID(),
    path: "/" + path,
  });
  const local = uri.with({ scheme: "file" });
  const stale = [
    { input: new mock.TabInputText(uri) },
    { input: new mock.TabInputTextDiff(local, uri) },
    { input: new mock.TabInputTextDiff(uri, local) },
  ];
  mock.window.tabGroups.all[0].tabs.push(...stale, {
    input: new mock.TabInputText(local),
  });
  files.update(remote);
  assert.deepEqual(state.closed, stale);
  assert.deepEqual(state.reads, []);
});

test("selecting an open file refreshes only that document", async () => {
  const { files, remote, state, shown } = setup();
  await files.open(remote, path);
  const first = shown();
  await files.open(remote, other);
  await files.open(remote, path);
  assert.deepEqual(state.events, [{ type: 1, uri: first }]);
});

test("a timeout on re-selection leaves an open tab readable on retry", async () => {
  const { files, remote, state, shown, provider } = setup();
  await files.open(remote, path);
  const uri = shown();
  state.read = () => {
    throw Object.assign(new Error("private info"), { code: "timeout" });
  };
  await assert.rejects(files.open(remote, path), /temporarily unavailable/);
  assert.deepEqual(state.closed, []);
  state.read = () => "updated";
  assert.equal(
    new TextDecoder().decode(await provider.readFile(uri)),
    "updated",
  );
});

test("remote Explorer reads real configuration sources only for the bound session", async () => {
  const { workspace, Uri, state, window } = mock;
  const root = Uri.from({
    scheme: "spook-config",
    authority: "home-test",
    path: "/example/config",
  });
  workspace.workspaceFolders = [{ uri: root }];
  workspace.isTrusted = true;
  window.tabGroups.all = [{ tabs: [] }];
  state.events = [];
  const home = "https://example.test/";
  const context = {
    subscriptions: [],
    globalState: { get: () => [{ home, uri: root.toString() }] },
  } as unknown as ExtensionContext;
  const source = "# Noël\r\nfoo: !include packages/a.yaml\r\n";
  const reads: string[] = [];
  const writes: string[] = [];
  const writable: string[] = ["packages/a.yaml"];
  window.showWarningMessage = () =>
    assert.fail("File access follows the home grant without a prompt");
  const remote = {
    name: "Canal House",
    home,
    client: {
      result: { capabilities: ["editor.configuration_files"] },
      async request(
        command: string,
        payload: {
          workspace: boolean;
          path?: string;
          save?: { text: string; revision: string };
        },
      ) {
        assert.equal(command, "spook/editor/shared_yaml");
        assert.equal(payload.workspace, true);
        if (!payload.path)
          return { files: ["configuration.yaml", "packages/a.yaml"], writable };
        if (payload.save) {
          writes.push(payload.save.revision);
          return { revision: "a".repeat(64) };
        }
        reads.push(payload.path);
        return { text: source };
      },
    },
  } as unknown as Remote;
  const update = registerConfigurationFiles(context, () => remote);
  update(remote);
  const provider = state.provider;
  const settings = Uri.joinPath(root, ".vscode/settings.json");
  assert.equal((await provider.stat(settings)).permissions, 1);
  assert.deepEqual(
    JSON.parse(new TextDecoder().decode(await provider.readFile(settings))),
    {
      "terminal.integrated.defaultProfile.osx": "Home Assistant",
      "terminal.integrated.defaultProfile.windows": "Home Assistant",
      "terminal.integrated.defaultProfile.linux": "Home Assistant",
    },
  );
  await assert.rejects(async () =>
    provider.writeFile(settings, new Uint8Array(), {
      create: true,
      overwrite: true,
    }),
  );
  assert.deepEqual(reads, []);
  assert.deepEqual(writes, []);
  const file = Uri.joinPath(root, "configuration.yaml");
  assert.deepEqual(await provider.readDirectory(root), [
    ["configuration.yaml", 1],
    ["packages", 2],
  ]);
  assert.deepEqual(
    await provider.readDirectory(Uri.joinPath(root, "packages")),
    [["a.yaml", 1]],
  );
  assert.deepEqual(
    await provider.readFile(file),
    new TextEncoder().encode(source),
  );
  assert.equal((await provider.stat(file)).size, Buffer.byteLength(source));
  state.activate(file);
  assert.equal(state.status.visible, false);
  state.activate(Uri.joinPath(root, "packages/a.yaml"));
  assert.equal(state.status.visible, true);
  assert.match(state.status.text, /Save → Canal House$/);
  state.autoSave = "afterDelay";
  state.settings();
  assert.match(state.status.text, /Auto Save → Canal House$/);
  assert.match(
    state.status.accessibilityInformation.label,
    /directly to Canal House/,
  );
  for (const scheme of ["file", "spook"]) {
    state.activate(file.with({ scheme }));
    assert.equal(state.status.visible, false);
  }
  state.activate(file);
  state.autoSave = "off";
  await assert.rejects(provider.writeFile(file, new Uint8Array()), /read-only/);
  for (const path of [
    "secrets.yaml",
    "packages/../configuration.yaml",
    ".storage/auth",
  ])
    await assert.rejects(provider.readFile(Uri.joinPath(root, path)));
  await assert.rejects(
    provider.readFile(file.with({ authority: "home-other" })),
  );
  assert.deepEqual(reads, ["configuration.yaml"]);
  const save = () =>
    provider.writeFile(file, new TextEncoder().encode("light: []"), {
      overwrite: true,
      create: false,
    });
  await assert.rejects(save(), /read-only/);
  writable.push("configuration.yaml");
  assert.equal((await provider.stat(file)).permissions, undefined);
  assert.equal(state.status.visible, true);
  assert.doesNotMatch(state.status.text, /Auto Save/);
  await save();
  workspace.textDocuments = [{ uri: file, isDirty: true }];
  await provider.readFile(file);
  await save();
  assert.equal(writes.length, 2);
  assert.match(writes[0], /^[a-f0-9]{64}$/);
  assert.equal(writes[1], "a".repeat(64));
  writable.pop();
  await assert.rejects(save(), /read-only/);
  assert.equal(writes.length, 2);
  assert.equal(state.status.visible, false);
  workspace.textDocuments = [];
  const stale = provider.readFile(file);
  await Promise.resolve();
  await Promise.resolve();
  update(undefined);
  await assert.rejects(stale, /Reconnect/);
  await assert.rejects(provider.readDirectory(root), /Reconnect/);
  writable.push("configuration.yaml");
  update(remote);
  await provider.readFile(file);
  await save();
  assert.equal(writes.length, 3);
  assert.equal(state.status.visible, true);
  writable.pop();
  update(undefined);
  assert.equal(state.status.visible, false);
  state.activate(undefined);
  update(remote);
  await provider.readFile(file);
  await assert.rejects(save(), /read-only/);
  assert.equal(writes.length, 3);
});

function mockPolling(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // Keep the content digest inside the mocked tick, off the worker pool.
  t.mock.method(
    crypto.subtle,
    "digest",
    async (_algorithm: string, bytes: Uint8Array) =>
      Uint8Array.from(createHash("sha256").update(bytes).digest()).buffer,
  );
  return async () => {
    mock.state.events = [];
    t.mock.timers.tick(10000);
    await flush();
    return mock.state.events;
  };
}

test("remote watches share polling, protect dirty buffers and stop with the session", async (t) => {
  const poll = mockPolling(t);
  const { workspace, Uri, state, window } = mock;
  const root = Uri.from({
    scheme: "spook-config",
    authority: "home-test",
    path: "/example/config",
  });
  const file = Uri.joinPath(root, "configuration.yaml");
  const home = "https://example.test/";
  workspace.workspaceFolders = [{ uri: root }];
  workspace.isTrusted = true;
  const context = {
    subscriptions: [],
    globalState: { get: () => [{ home, uri: root.toString() }] },
  } as unknown as ExtensionContext;
  let text = "a: 1";
  let lists = 0;
  let reads = 0;
  let missing = false;
  let saved = "";
  const files = ["configuration.yaml"];
  const directories: string[] = [];
  const remote = {
    home,
    client: {
      result: { capabilities: ["editor.configuration_files"] },
      async request(
        _command: string,
        payload: { path?: string; save?: { revision: string } },
      ) {
        if (!payload.path) {
          lists++;
          return { files, writable: files, managed_directories: directories };
        }
        if (payload.save) {
          saved = payload.save.revision;
          return { revision: "a".repeat(64) };
        }
        reads++;
        if (missing) throw Object.assign(new Error(), { code: "not_found" });
        return { text };
      },
    },
  } as unknown as Remote;
  const update = registerConfigurationFiles(context, () => remote);
  update(remote);
  const provider = state.provider;
  workspace.textDocuments = [];
  await provider.stat(file);
  missing = true;
  await assert.rejects(provider.readFile(file), /Not found/);
  assert.equal(lists, 1, "stat already loaded the directory");
  assert.equal(reads, 1, "the server still checks for revocation");
  missing = false;
  await provider.readFile(file);
  assert.equal(lists, 2, "revocation invalidates the listing for this file");
  assert.equal(reads, 2);
  await provider.readFile(file);
  assert.equal(lists, 2);
  assert.equal(reads, 3, "reopen always fetches current contents");
  const doc = { uri: file, isDirty: false, version: 1, getText: () => "a: 1" };
  workspace.textDocuments = [doc];
  const watch = provider.watch(root, { recursive: true });
  const direct = provider.watch(file, { recursive: false });
  await poll();
  assert.equal(lists, 3);
  assert.equal(reads, 4);
  assert.deepEqual(state.events, []);
  const packages = Uri.joinPath(root, "packages");
  directories.push("packages");
  await poll();
  assert.deepEqual(state.events, [
    { type: 1, uri: root },
    { type: 2, uri: packages },
  ]);
  await poll();
  assert.deepEqual(state.events, []);
  directories.pop();
  await poll();
  assert.deepEqual(state.events, [
    { type: 1, uri: root },
    { type: 3, uri: packages },
  ]);
  await poll();
  assert.deepEqual(state.events, []);
  missing = true;
  await poll();
  assert.deepEqual(state.events, [{ type: 3, uri: file }]);
  await poll();
  assert.deepEqual(state.events, []);
  missing = false;
  await poll();
  assert.deepEqual(state.events, [{ type: 2, uri: file }]);
  await provider.readFile(file);
  text = "a: 2";
  // Search reads the new bytes while the clean editor still shows a: 1.
  await provider.readFile(file);
  await poll();
  assert.deepEqual(state.events, [{ type: 1, uri: file }]);
  await provider.readFile(file);
  doc.version++;
  doc.getText = () => "a: 2";
  state.change({ document: doc });
  await poll();
  assert.deepEqual(state.events, []);
  doc.isDirty = true;
  text = "a: 3";
  files.push("scripts.yaml");
  const count = reads;
  await poll();
  assert.equal(count, reads);
  assert.deepEqual(state.events, [
    { type: 1, uri: root },
    { type: 2, uri: Uri.joinPath(root, "scripts.yaml") },
  ]);
  const otherFile = Uri.joinPath(root, "scripts.yaml");
  const before = await provider.stat(otherFile);
  await provider.writeFile(file, new TextEncoder().encode("a: 4"), {
    overwrite: true,
  });
  assert.equal((await provider.stat(otherFile)).mtime, before.mtime);
  assert.equal(saved, createHash("sha256").update("a: 2").digest("hex"));
  window.tabGroups.all = [];
  state.focus({ focused: false });
  const old = lists;
  await poll();
  assert.equal(lists, old);
  state.focus({ focused: true });
  files.pop();
  await poll();
  assert.deepEqual(state.events, [
    { type: 1, uri: root },
    { type: 3, uri: Uri.joinPath(root, "scripts.yaml") },
  ]);
  update(undefined);
  await poll();
  assert.equal(lists, old + 1);
  update(remote);
  watch.dispose();
  direct.dispose();
  await poll();
  assert.equal(lists, old + 1);
  provider.watch(root, { recursive: true });
  for (const item of context.subscriptions) item?.dispose?.();
  await poll();
  assert.equal(lists, old + 1);
  workspace.textDocuments = [];
});

test("remote files keep their tab and text during a drop, and are never saved by it", async (t) => {
  const poll = mockPolling(t);
  const { workspace, Uri, state, window } = mock;
  const root = Uri.from({
    scheme: "spook-config",
    authority: "home-test",
    path: "/example/config",
  });
  const file = Uri.joinPath(root, "configuration.yaml");
  const scripts = Uri.joinPath(root, "scripts.yaml");
  const home = "https://example.test/";
  workspace.workspaceFolders = [{ uri: root }];
  workspace.textDocuments = [];
  workspace.isTrusted = true;
  const tabs = [
    { input: new mock.TabInputText(file), isDirty: false },
    { input: new mock.TabInputText(scripts), isDirty: true },
  ];
  window.tabGroups.all = [{ tabs: [...tabs] }];
  Object.assign(state, { events: [], closed: [] });
  const context = {
    subscriptions: [],
    globalState: { get: () => [{ home, uri: root.toString() }] },
  } as unknown as ExtensionContext;
  t.after(() => {
    workspace.textDocuments = [];
    for (const item of context.subscriptions) item?.dispose?.();
  });
  const requests: { path?: string; save?: { text: string } }[] = [];
  const paths = ["configuration.yaml", "scripts.yaml"];
  let text = "a: 1";
  const remote = {
    home,
    name: "Canal House",
    client: {
      result: { capabilities: ["editor.configuration_files"] },
      async request(_command: string, payload: (typeof requests)[number]) {
        requests.push(payload);
        if (!payload.path) return { files: paths, writable: paths };
        return payload.save ? { revision: "a".repeat(64) } : { text };
      },
    },
  } as unknown as Remote;
  let active: Remote | undefined = remote;
  const update = registerConfigurationFiles(context, () => active);
  update(remote);
  const provider = state.provider;
  await provider.readFile(file);
  await provider.readFile(scripts);
  workspace.textDocuments = [
    { uri: file, isDirty: false, version: 1, getText: () => "a: 1" },
    { uri: scripts, isDirty: true, version: 2, getText: () => "a: mine" },
  ];
  provider.watch(root, { recursive: true });
  const save = () =>
    provider.writeFile(scripts, new TextEncoder().encode("a: mine"), {
      overwrite: true,
      create: false,
    });

  active = undefined;
  update(undefined, away("reconnecting", home));
  assert.deepEqual(state.closed, []);
  assert.deepEqual(await poll(), [], "nothing is said to be gone");
  const before = requests.length;
  await assert.rejects(save(), /not saved. Your changes stay in the editor/);
  await assert.rejects(provider.readFile(file), /Canal House is not connected/);
  assert.equal(requests.length, before);

  text = "a: 2";
  active = { ...remote };
  update(active);
  assert.deepEqual(state.closed, []);
  assert.deepEqual(
    state.events,
    [
      { type: 1, uri: root },
      { type: 1, uri: file },
    ],
    "the unsaved file is left alone",
  );
  assert.ok(
    requests.every(({ save }) => !save),
    "a failed save is not sent again by itself",
  );
  assert.equal(new TextDecoder().decode(await provider.readFile(file)), "a: 2");
  await save();
  assert.equal(requests.at(-1)?.save?.text, "a: mine");

  active = undefined;
  update(undefined, away("reconnecting", home));
  state.events = [];
  update();
  assert.deepEqual(state.closed, [tabs[0]], "a goodbye closes clean tabs");
  assert.ok(
    state.events.some(
      (event: { type: number; uri: Uri }) =>
        event.type === 3 && event.uri.toString() === file.toString(),
    ),
  );
});

for (const scenario of [
  "reconnect",
  "revoke",
  "regrant",
  "revoke offline",
  "revoke after undo before first poll",
]) {
  test(`remote watches resume after undo following ${scenario}`, async (t) => {
    const poll = mockPolling(t);
    const { workspace, Uri, state, window } = mock;
    const root = Uri.from({
      scheme: "spook-config",
      authority: "home-test",
      path: "/example/config",
    });
    const file = Uri.joinPath(root, "configuration.yaml");
    const home = "https://example.test/";
    workspace.workspaceFolders = [{ uri: root }];
    workspace.isTrusted = true;
    window.tabGroups.all = [];
    state.events = [];
    const context = {
      subscriptions: [],
      globalState: { get: () => [{ home, uri: root.toString() }] },
    } as unknown as ExtensionContext;
    t.after(() => {
      workspace.textDocuments = [];
      for (const item of context.subscriptions) item?.dispose?.();
    });
    let text = "a: 1";
    let granted = true;
    let reads = 0;
    const remote = {
      home,
      client: {
        result: { capabilities: ["editor.configuration_files"] },
        async request(_command: string, payload: { path?: string }) {
          if (!payload.path) {
            const files = granted ? ["configuration.yaml"] : [];
            return { files, writable: files };
          }
          assert.ok(granted);
          reads++;
          return { text };
        },
      },
    } as unknown as Remote;
    const observed: unknown[] = [];
    const update = registerConfigurationFiles(
      context,
      () => remote,
      undefined,
      (changes) => observed.push(...changes),
    );
    update(remote);
    const provider = state.provider;
    workspace.textDocuments = [];
    await provider.readFile(file);
    const doc = { uri: file, isDirty: true, getText: () => "a: 1" };
    workspace.textDocuments = [doc];
    provider.watch(root, { recursive: true });
    const earlyUndo = scenario === "revoke after undo before first poll";
    const reconnect =
      scenario === "reconnect" || scenario === "revoke offline" || earlyUndo;
    if (reconnect) update(undefined);
    text = "a: 2";
    granted = scenario === "reconnect" || earlyUndo;
    if (reconnect) update(remote);
    if (!earlyUndo) {
      assert.deepEqual(await poll(), []);
      if (!granted) {
        // The current grant takes effect immediately even with a deferred event.
        await assert.rejects(provider.stat(file), /Not found/);
        if (scenario === "regrant") granted = true;
      }
      assert.deepEqual(await poll(), []);
    }
    assert.equal(reads, 1, "do not replace dirty content");
    observed.length = 0;
    doc.isDirty = false;
    state.change({ document: doc });
    if (earlyUndo) granted = false;
    assert.deepEqual(
      await poll(),
      granted
        ? [{ type: 1, uri: file }]
        : [
            { type: 1, uri: root },
            { type: 3, uri: file },
          ],
    );
    assert.deepEqual(observed, state.events);
    assert.deepEqual(await poll(), [], "notify only once");
  });
}

test("a standalone repair opens only explicitly requested files under the current home's grants", async () => {
  const { workspace, state, window } = mock;
  workspace.workspaceFolders = [];
  workspace.isTrusted = true;
  workspace.textDocuments = [];
  window.tabGroups.all = [];
  state.events = [];
  state.provider = undefined;
  const path = "configuration.yaml";
  const writes: string[] = [];
  let active: Remote | undefined = {
    home: "https://house.test/",
    name: "Canal House",
    client: {
      result: { capabilities: ["editor.configuration_files"] },
      async request(
        _command: string,
        payload: { path?: string; save?: { text: string } },
      ) {
        if (!payload.path)
          return { files: [path, "scripts.yaml"], writable: [path] };
        if (payload.save) {
          writes.push(payload.save.text);
          return { revision: "a".repeat(64) };
        }
        return { text: "http: {}" };
      },
    },
  } as unknown as Remote;
  const context = { subscriptions: [] } as unknown as ExtensionContext;
  const update = registerConfigurationFiles(context, () => active);
  update(active);
  assert.equal(update.reported("secrets.yaml"), undefined);
  assert.equal(state.provider, undefined);
  const file = update.reported(path)!;
  const provider: FileSystemProvider = state.provider;
  assert.equal(file.scheme, "spook-config");
  assert.equal(file.path, "/Canal House/config/configuration.yaml");
  await assert.rejects(
    provider.readFile(
      file.with({ path: file.path.replace(path, "scripts.yaml") }),
    ) as Promise<Uint8Array>,
  );
  await provider.readFile(file);
  await provider.writeFile(file, new TextEncoder().encode("http: {}\n"), {
    create: false,
    overwrite: true,
  });
  assert.deepEqual(writes, ["http: {}\n"]);
  const home = active.home;
  workspace.textDocuments = [{ uri: file, isDirty: true }];
  assert.equal(update.hasDirtyRepair(home), true);
  active = undefined;
  update();
  await assert.rejects(provider.readFile(file) as Promise<Uint8Array>);
  assert.equal(update.hasDirtyRepair(home), true);
  assert.equal(update.hasDirtyRepair("https://other.test/"), false);
  workspace.textDocuments = [
    { uri: file, isDirty: false },
    { uri: file.with({ authority: "other" }), isDirty: true },
  ];
  assert.equal(update.hasDirtyRepair(home), false);
  workspace.textDocuments = [];
});

test("remote Explorer creates, renames and deletes only in granted directories", async (t) => {
  const poll = mockPolling(t);
  const { workspace, Uri, state, window } = mock;
  const root = Uri.from({
    scheme: "spook-config",
    authority: "home-test",
    path: "/example/config",
  });
  workspace.workspaceFolders = [{ uri: root }];
  workspace.textDocuments = [];
  workspace.isTrusted = true;
  window.tabGroups.all = [];
  state.events = [];
  const home = "https://example.test/";
  const context = {
    subscriptions: [],
    globalState: { get: () => [{ home, uri: root.toString() }] },
  } as unknown as ExtensionContext;
  let paths: string[] = [];
  const created: Record<string, string> = {};
  const calls: unknown[] = [];
  const revision = createHash("sha256").update("").digest("hex");
  const external: string[] = [];
  const remote = {
    home,
    client: {
      result: { capabilities: ["editor.configuration_files"] },
      async request(
        _command: string,
        payload: {
          path?: string;
          change?: {
            create?: string;
            rename?: string;
            delete?: boolean;
            mkdir?: boolean;
            rmdir?: boolean;
          };
        },
      ) {
        if (!payload.path)
          return {
            files: [...paths, ...external],
            writable: paths,
            managed_directories: ["packages", ...Object.keys(created)],
            created_directories: created,
          };
        if (!payload.change) return { text: "" };
        calls.push(payload);
        // Another client adds a file while the first rename is in flight.
        if (payload.change.rename && !external.length)
          external.push("scripts.yaml");
        if (payload.change?.mkdir) created[payload.path] = revision;
        else if (payload.change?.rmdir) delete created[payload.path];
        else if (payload.change?.delete) paths = [];
        else paths = [payload.change?.rename ?? payload.path];
        return { revision };
      },
    },
  } as unknown as Remote;
  const update = registerConfigurationFiles(context, () => remote);
  update(remote);
  const provider: FileSystemProvider = state.provider;
  const watch = provider.watch(root, { recursive: true, excludes: [] });
  const dir = Uri.joinPath(root, "packages");
  const source = Uri.joinPath(dir, "sample.yaml");
  const target = Uri.joinPath(dir, "moved.yaml");
  const outside = Uri.joinPath(root, "configuration.yaml");
  const create = (uri: Uri) =>
    Promise.resolve(
      provider.writeFile(uri, new Uint8Array(), {
        create: true,
        overwrite: false,
      }),
    );
  const rename = (uri: Uri) =>
    Promise.resolve(provider.rename(source, uri, { overwrite: true }));
  const remove = (uri: Uri) =>
    Promise.resolve(provider.delete(uri, { recursive: true }));
  assert.deepEqual(await provider.readDirectory(root), [["packages", 2]]);
  assert.deepEqual(await provider.readDirectory(dir), []);
  assert.equal((await provider.stat(dir)).type, 2);
  await assert.rejects(create(outside));
  await assert.rejects(create(Uri.joinPath(dir, "secrets.yaml")));
  await create(source);
  assert.deepEqual(await poll(), []);
  await assert.rejects(create(source));
  await assert.rejects(rename(outside));
  workspace.textDocuments = [{ uri: source, isDirty: true }];
  await assert.rejects(rename(target));
  await assert.rejects(remove(source));
  workspace.textDocuments = [];
  await rename(target);
  assert.deepEqual(await poll(), [
    { type: 1, uri: root },
    { type: 2, uri: Uri.joinPath(root, "scripts.yaml") },
  ]);
  assert.deepEqual(await poll(), []);
  await remove(target);
  assert.deepEqual(await poll(), []);
  await assert.rejects(remove(dir));
  assert.deepEqual(calls, [
    { workspace: true, path: "packages/sample.yaml", change: { create: "" } },
    {
      workspace: true,
      path: "packages/sample.yaml",
      change: { revision, rename: "packages/moved.yaml" },
    },
    {
      workspace: true,
      path: "packages/moved.yaml",
      change: { revision, delete: true },
    },
  ]);

  const room = Uri.joinPath(dir, "room");
  const moved = Uri.joinPath(room, "file.yaml");
  const mkdir = (uri: Uri) => Promise.resolve(provider.createDirectory(uri));
  await assert.rejects(mkdir(Uri.joinPath(root, "new")));
  await assert.rejects(mkdir(Uri.joinPath(dir, ".private")));
  await mkdir(room);
  assert.deepEqual(await poll(), []);
  await assert.rejects(mkdir(room));
  assert.deepEqual(await provider.readDirectory(dir), [["room", 2]]);
  await create(source);
  await rename(moved);
  await assert.rejects(remove(room));
  await remove(moved);
  created["packages/room"] = "c".repeat(64);
  await assert.rejects(remove(room));
  created["packages/room"] = revision;
  await remove(room);
  assert.deepEqual(await poll(), []);
  watch.dispose();
  assert.deepEqual(calls.at(-1), {
    workspace: true,
    path: "packages/room",
    change: { rmdir: true, revision },
  });
  assert.deepEqual(await provider.readDirectory(dir), []);
});

test("remote revision hints reconcile closed includes without reloading on focus", async (t) => {
  const poll = mockPolling(t);
  const { workspace, Uri, state } = mock;
  const root = Uri.from({
    scheme: "spook-config",
    authority: "home-test",
    path: "/example/config",
  });
  const home = "https://example.test/";
  workspace.workspaceFolders = [{ uri: root }];
  workspace.isTrusted = true;
  workspace.textDocuments = [];
  const files = Array.from({ length: 33 }, (_, i) => `scripts/${i}.yaml`);
  const markers = new Map(files.map((file) => [file, "initial"]));
  const reads: string[] = [];
  const listings: (boolean | undefined)[] = [];
  let concurrent = 0;
  let peak = 0;
  let offline = false;
  const remote = {
    home,
    client: {
      result: {
        capabilities: ["editor.configuration_files", "editor.file_revisions"],
      },
      async request(
        _command: string,
        payload: { path?: string; include_revisions?: boolean },
      ) {
        if (!payload.path) {
          listings.push(payload.include_revisions);
          return {
            files,
            file_revisions: payload.include_revisions
              ? Object.fromEntries(markers)
              : undefined,
          };
        }
        peak = Math.max(peak, ++concurrent);
        await Promise.resolve();
        concurrent--;
        reads.push(payload.path);
        if (offline) throw new Error("offline");
        if (!markers.has(payload.path))
          throw Object.assign(new Error(), { code: "not_found" });
        return { text: "name: " + markers.get(payload.path) };
      },
    },
  } as unknown as Remote;
  const context = {
    subscriptions: [],
    globalState: { get: () => [{ home, uri: root.toString() }] },
  } as unknown as ExtensionContext;
  const connect = registerConfigurationFiles(context, () => remote);
  connect(remote);
  const provider = state.provider;
  const watch = provider.watch(root, { recursive: true });
  for (const file of files) await provider.readFile(Uri.joinPath(root, file));
  await provider.stat(root);
  await provider.stat(Uri.joinPath(root, files[0]));
  assert.deepEqual(listings, [true, undefined]);
  reads.length = 0;
  state.events = [];
  state.focus({ focused: false });
  state.focus({ focused: true });
  t.mock.timers.tick(0);
  await flush();
  assert.deepEqual(state.events, []);
  assert.deepEqual(listings, [true, undefined, true]);
  assert.deepEqual(await poll(), []);
  assert.deepEqual(reads, []);

  const last = files.at(-1)!;
  const uri = Uri.joinPath(root, last);
  const burst = files.slice(-24);
  for (const file of burst) markers.set(file, "changed");
  assert.deepEqual(
    await poll(),
    burst.map((file) => ({ type: 1, uri: Uri.joinPath(root, file) })),
  );
  assert.deepEqual(await poll(), []);
  assert.deepEqual(reads, []);
  // The consumer checks the current grant and fetches each changed file once.
  await provider.readFile(uri);
  assert.deepEqual(reads, [last]);

  markers.set(last, "later");
  const doc = { uri, isDirty: true };
  workspace.textDocuments = [doc];
  assert.deepEqual(await poll(), []);
  assert.deepEqual(reads, [last]);
  doc.isDirty = false;
  offline = true;
  assert.deepEqual(await poll(), []);
  offline = false;
  assert.deepEqual(await poll(), [{ type: 1, uri }]);
  assert.deepEqual(reads, [last, last, last]);
  markers.delete(last);
  assert.deepEqual(await poll(), [{ type: 3, uri }]);
  assert.deepEqual(await poll(), []);
  markers.set(last, "restored");
  assert.deepEqual(await poll(), [{ type: 2, uri }]);

  // A failed consumer read must not leave the index stuck on a missing file.
  workspace.textDocuments = [];
  markers.set(last, "retry");
  assert.deepEqual(await poll(), [{ type: 1, uri }]);
  offline = true;
  await assert.rejects(provider.readFile(uri));
  offline = false;
  assert.deepEqual(await poll(), [{ type: 1, uri }]);
  assert.deepEqual(await poll(), []);

  // Multiple open editors can change together after an external sync.
  const open = files.slice(0, 9);
  workspace.textDocuments = open.map((file) => ({
    uri: Uri.joinPath(root, file),
    isDirty: false,
  }));
  for (const file of open) markers.set(file, "sync");
  assert.deepEqual(
    await poll(),
    open.map((file) => ({ type: 1, uri: Uri.joinPath(root, file) })),
  );
  assert.equal(peak, 4);
  assert.deepEqual(await poll(), []);
  workspace.textDocuments = [];

  // Reconnect with a missing include. There is no successful read yet.
  markers.delete(last);
  connect(undefined);
  connect(remote);
  await assert.rejects(provider.readFile(uri));
  markers.set(last, "back");
  assert.deepEqual(await poll(), [{ type: 2, uri }]);
  // Older homes have no revision hints, including on the first scan.
  remote.client.result.capabilities = ["editor.configuration_files"];
  connect(undefined);
  connect(remote);
  markers.delete(last);
  await assert.rejects(provider.readFile(uri));
  markers.set(last, "back again");
  assert.deepEqual(await poll(), [{ type: 2, uri }]);
  watch.dispose();
  workspace.textDocuments = [];
});
