import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext, Uri } from "vscode";
import {
  identity,
  render,
  type EditorAPI,
  type ManagedDocument,
} from "../../../src/editor/drafts/draft.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
export const commands={},languages={
  async setTextDocumentLanguage(doc, languageId) {
    workspace.closed(doc);
    doc.languageId=languageId;
    workspace.opened(doc);
    return doc;
  }
},FileType={File:1},FileChangeType={Changed:1},
  FileSystemError={FileNotFound:()=>new Error("Missing file"),Unavailable:message=>new Error(message)},
  Location={},Position={},SymbolInformation={},SymbolKind={};
export class Disposable {}
export class EventEmitter {fire(){}}
export class Uri {
  static from(fields){return Object.assign(new Uri(),fields)}
  static parse(text){
    const {groups}=/^(?<scheme>[^:]*):[/][/](?<authority>[^/]*)(?<path>.*)$/.exec(text);
    return Uri.from(groups);
  }
  toString(){return this.scheme+"://"+this.authority+this.path}
}
export const window={registerFileDecorationProvider(){},showWarningMessage(){}};
export const workspace={
  registerFileSystemProvider(scheme,provider){this.provider=provider;this.textDocuments=[]},
  registerTextDocumentContentProvider(){},
  onDidOpenTextDocument(listener){this.opened=listener},
  onDidSaveTextDocument(){},
  onDidChangeTextDocument(listener){this.typed=listener},onDidCloseTextDocument(listener){this.closed=listener},
  async openTextDocument(uri){
    const text=new TextDecoder().decode(await this.provider.readFile(uri));
    const document={uri,languageId:"yaml",isClosed:false,isDirty:false,getText:()=>text};
    this.textDocuments.push(document);
    this.opened(document);
    return document;
  },
  close(doc){
    doc.isClosed=true;
    this.textDocuments=this.textDocuments.filter(item=>item!==doc);
    this.closed(doc);
  },
};
`);
const { workspace, languages } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { knowConnectedHome } =
  await import("../../../src/connection/home-name.ts");
const { registerFiles } =
  await import("../../../src/editor/workspace/draft-files.ts");
hooks.deregister();

const home = "https://house.example/";
const ref = { kind: "automation", id: "automation.hall" } as const;
const item: ManagedDocument = {
  key: "42",
  revision: "r1",
  ownership: "managed",
  config: {
    alias: "Hall",
    initial_state: false,
    use_blueprint: { path: "test/demo.yaml" },
  },
};
const submitted = "# local comment\n" + render(item.config);
const edited = submitted.replace("Hall", "Evening");

function fixture() {
  const state = new Map<string, unknown>();
  const secrets = new Map<string, string>();
  const context = {
    subscriptions: [],
    workspaceState: {
      keys: () => [...state.keys()],
      get: (key: string) => state.get(key),
      async update(key: string, value: unknown) {
        if (value === undefined) state.delete(key);
        else state.set(key, value);
      },
    },
    globalState: { get: () => undefined },
    secrets: {
      async get(key: string) {
        return secrets.get(key);
      },
      async store(key: string, value: string) {
        secrets.set(key, value);
      },
      async delete(key: string) {
        secrets.delete(key);
      },
    },
  } as unknown as ExtensionContext;
  const calls: unknown[] = [];
  const api: EditorAPI = {
    async choose() {
      assert.fail("Unexpected picker");
    },
    async open(...args) {
      calls.push(["open", ...args]);
      return item;
    },
    async save(...args) {
      calls.push(["save", ...args]);
      return { revision: "r2", loaded: true, load_error: null };
    },
  };
  const reload = () => registerFiles(context, api);
  return { reload, files: reload(), api, state, secrets, calls };
}

function write(uri: Uri, text: string) {
  return workspace.provider.writeFile(uri, new TextEncoder().encode(text), {
    create: false,
    overwrite: true,
  });
}

test("recover a pending draft offline and adopt the created document in the original tab", async () => {
  const { files, reload, api, calls, state, secrets } = fixture();
  const doc = await files.openNew(home, "automation", submitted);
  assert.match(doc.uri.authority, /^new-/);
  const draft = files.lookup(doc.uri)!;
  assert.ok(draft.isNew);
  assert.equal(doc.getText(), submitted);
  await assert.rejects(draft.publish(api, submitted), /first/);
  workspace.close(doc);
  const restarted = reload();
  const { found } = await restarted.localChanges();
  assert.equal(found.length, 1);
  assert.equal(found[0].key, draft.key);
  assert.doesNotMatch(JSON.stringify([...state]), /local comment/);
  const resultUri = await restarted.referenceUri(
    home,
    found[0].ref,
    draft.key,
    found[0],
  );
  assert.equal(resultUri.toString(), doc.uri.toString());
  const restored = await restarted.reopenLocal(found[0]);
  assert.equal(restored.uri.toString(), doc.uri.toString());
  assert.equal(restored.getText(), submitted);
  assert.equal(restored.languageId, "spook-yaml");
  const previous = restarted.lookup(restored.uri)!;
  await restarted.adopt(restored.uri, previous, submitted, ref, item);
  const managed = restarted.lookup(restored.uri)!;
  assert.ok(!managed.isNew);
  assert.equal(managed.key, item.key);
  assert.equal(managed.revision, item.revision);
  assert.equal(managed.original, submitted);
  assert.equal(managed.snapshot, undefined);
  assert.equal(await restarted.sourceUri(home, ref, item.key), restored.uri);
  assert.equal(secrets.size, 0);
  assert.deepEqual((await restarted.localChanges()).found, []);
  assert.deepEqual(calls, []);

  // The unchanged URI must resolve to the registered document after reload.
  const next = reload();
  const reopened = await workspace.openTextDocument(doc.uri);
  assert.equal(reopened.getText(), render(item.config));
  assert.deepEqual(calls, [["open", home, ref]]);
  await write(doc.uri, edited);
  assert.deepEqual(calls, [["open", home, ref]]);
  const changed = next.lookup(doc.uri)!;
  assert.deepEqual(changed.snapshot, { text: edited, revision: item.revision });
  await changed.publish(api, edited);
  assert.deepEqual(calls.at(-1), [
    "save",
    home,
    ref.kind,
    item.key,
    item.revision,
    { ...item.config, alias: "Evening" },
  ]);
});

test("a local save during creation moves recovery to the assigned identity", async () => {
  const { files, reload, calls, secrets, state } = fixture();
  const doc = await files.openNew(home, "automation", submitted);
  const pending = files.lookup(doc.uri)!;
  await write(doc.uri, edited);
  await files.adopt(doc.uri, pending, submitted, ref, item);
  workspace.close(doc);
  const restored = reload();
  const id = await identity(home, ref.kind, item.key);
  assert.deepEqual(
    [...secrets.keys()],
    ["spook.draft." + state.get("spook.draftNamespace") + "." + id],
  );
  assert.deepEqual((await restored.localChanges()).found, [
    { id, home, ref, key: item.key, dirty: false },
  ]);
  const reopened = await workspace.openTextDocument(doc.uri);
  assert.equal(reopened.getText(), edited);
  assert.equal(restored.lookup(doc.uri)?.original, submitted);
  assert.deepEqual(calls, []);
});

test("a newer copy from a tab that closed again goes along with the created item", async () => {
  const { files, reload, secrets } = fixture();
  const doc = await files.openNew(home, "automation", submitted);
  const pending = files.lookup(doc.uri)!;
  workspace.close(doc);

  // Home Assistant is still making it. The same draft opens again, gets an
  // edit and closes.
  const again = await files.reopenLocal((await files.localChanges()).found[0]);
  await write(again.uri, edited);
  workspace.close(again);

  const kept = await files.adopt(doc.uri, pending, submitted, ref, item);
  assert.equal(kept?.text, edited);
  assert.equal(secrets.size, 1);

  const restarted = reload();
  const { found } = await restarted.localChanges();
  assert.deepEqual(
    found.map(({ key }) => key),
    [item.key],
  );
  const restored = await workspace.openTextDocument(doc.uri);
  assert.equal(restored.getText(), edited);
  assert.equal(restarted.lookup(doc.uri)?.original, submitted);
  assert.equal(restarted.lookup(doc.uri)?.revision, item.revision);
});

test("an edit that arrives while the created item gets its place goes along too", async () => {
  const { files, secrets, state } = fixture();
  const doc = await files.openNew(home, "automation", submitted);
  const pending = files.lookup(doc.uri)!;
  const [local] = (await files.localChanges()).found;
  workspace.close(doc);

  // The copy that was there first is read. Then the tab is back for a moment.
  const old =
    "spook.draft." + state.get("spook.draftNamespace") + "." + local.id;
  const read = secrets.get.bind(secrets);
  let reopened = false;
  secrets.get = (key: string) => {
    const copy = read(key);
    if (key === old && !reopened) {
      reopened = true;
      void files.reopenLocal(local).then(async (again) => {
        await write(again.uri, edited);
        workspace.close(again);
      });
    }
    return copy;
  };
  const kept = await files.adopt(doc.uri, pending, submitted, ref, item);
  secrets.get = read;
  assert.ok(reopened);
  assert.equal(kept?.text, edited);
  const [entry, ...others] = (await files.localChanges()).found;
  assert.deepEqual([entry.key, others], [item.key, []]);
  assert.equal((await files.reopenLocal(entry)).getText(), edited);
});

test("a created item never goes over a draft that it has already", async () => {
  const { files } = fixture();
  const doc = await files.openNew(home, "automation", submitted);
  const pending = files.lookup(doc.uri)!;
  await write(doc.uri, edited);
  workspace.close(doc);

  const uri = await files.attach(home, ref, item);
  const other = await workspace.openTextDocument(uri);
  const mine = submitted.replace("Hall", "Attic");
  await write(uri, mine);
  workspace.close(other);

  await files.adopt(doc.uri, pending, submitted, ref, item);
  const texts = [];
  for (const entry of (await files.localChanges()).found)
    texts.push((await files.reopenLocal(entry)).getText());
  assert.deepEqual(texts.sort(), [mine, edited].sort());
});

test("text that could not be kept is not what the file says", async () => {
  const { files, reload, secrets } = fixture();
  const doc = await files.openNew(home, "automation", submitted);
  const draft = files.lookup(doc.uri)!;
  const { edited: at } = draft;
  const reads = async () =>
    new TextDecoder().decode(await workspace.provider.readFile(doc.uri));

  const set = secrets.set.bind(secrets);
  secrets.set = () => {
    throw new Error("locked");
  };
  await assert.rejects(write(doc.uri, edited), /locked/);
  assert.equal(await reads(), submitted);
  assert.deepEqual([draft.text, draft.edited], [submitted, at]);

  secrets.set = set;
  await write(doc.uri, edited);
  assert.equal(await reads(), edited);
  workspace.close(doc);
  const again = reload();
  const [found] = (await again.localChanges()).found;
  assert.equal((await again.reopenLocal(found)).getText(), edited);
});

test("a refused item can be saved again from a tab that closed twice", async () => {
  const { files } = fixture();
  const doc = await files.openNew(home, "automation", submitted);
  const pending = files.lookup(doc.uri)!;
  pending.revision = "creating";
  await files.persist(doc.uri, pending);
  workspace.close(doc);
  const again = await files.reopenLocal((await files.localChanges()).found[0]);
  await write(again.uri, edited);
  workspace.close(again);

  pending.revision = "";
  await files.creationRejected(doc.uri, pending);
  const last = await files.reopenLocal((await files.localChanges()).found[0]);
  assert.equal(last.getText(), edited);
  assert.equal(files.lookup(last.uri)?.revision, "");
});

test("discard only the selected pending script and recover an uncertain create without opening the home", async () => {
  const { files, reload, calls, secrets } = fixture();
  const first = await files.openNew(home, "script", "alias: One\n");
  const second = await files.openNew(home, "script", "alias: Two\n");
  const pending = files.lookup(second.uri)!;
  pending.revision = "creating";
  await files.persist(second.uri, pending);
  assert.notEqual(first.uri.authority, second.uri.authority);
  await files.discard(first.uri, files.lookup(first.uri)!);
  assert.equal(files.lookup(first.uri), undefined);
  assert.equal(secrets.size, 1);
  const restarted = reload();
  const { found } = await restarted.localChanges();
  assert.equal(found.length, 1);
  assert.equal(found[0].key, pending.key);
  await assert.rejects(workspace.openTextDocument(first.uri));
  await workspace.openTextDocument(second.uri);
  assert.equal(restarted.lookup(second.uri)?.revision, "creating");
  assert.deepEqual(calls, []);
});

test("closing the created tab frees its filename and stale recovery cannot replace it", async () => {
  const { files, secrets, state } = fixture();
  const doc = await files.openNew(home, "automation", submitted);
  const draft = files.lookup(doc.uri)!;
  const local = (await files.localChanges()).found[0];
  const stale = "spook.recovery." + local.id;
  const secret =
    "spook.draft." + state.get("spook.draftNamespace") + "." + local.id;
  const address = state.get(stale);
  const snapshot = secrets.get(secret)!;
  await files.adopt(doc.uri, draft, submitted, ref, item);
  workspace.close(doc);
  assert.equal(
    (await files.sourceUri(home, ref, item.key)).path,
    "/house.example/automations/hall.yaml",
  );
  state.set(stale, address);
  secrets.set(secret, snapshot);
  assert.deepEqual((await files.localChanges()).found, []);
  await assert.rejects(files.reopenLocal(local), /already created/);
});

test("adoption stays busy during recovery and still uses the assigned key on storage errors", async () => {
  const { files, secrets } = fixture();
  const doc = await files.openNew(home, "automation", submitted);
  const pending = files.lookup(doc.uri)!;
  let checked = false;
  secrets.delete = () => {
    checked = files.lookup(doc.uri)?.busy === true;
    throw new Error("storage error");
  };
  await files.adopt(doc.uri, pending, submitted, ref, item);
  assert.ok(checked);
  assert.equal(files.lookup(doc.uri)?.key, item.key);
  assert.equal(files.lookup(doc.uri)?.busy, false);
});

test("a draft can be discarded after closing its editor, without discarding a reopened copy", async () => {
  const { files } = fixture();
  const doc = await files.openNew(home, "script", "alias: Hello\n");
  const old = files.lookup(doc.uri)!;
  workspace.close(doc);
  const reopened = await files.reopenLocal(
    (await files.localChanges()).found[0],
  );
  await files.discard(doc.uri, old);
  const current = files.lookup(reopened.uri)!;
  assert.ok(current);
  workspace.close(reopened);
  await files.discard(doc.uri, current);
  assert.deepEqual((await files.localChanges()).found, []);
});

test("switching YAML language mode keeps the same draft and its save location", async () => {
  const { files, calls } = fixture();
  const doc = await files.openNew(home, "automation", submitted);
  const draft = files.lookup(doc.uri)!;
  assert.equal(doc.languageId, "spook-yaml");
  await languages.setTextDocumentLanguage(doc, "yaml");
  assert.equal(doc.languageId, "yaml");
  assert.equal(files.lookup(doc.uri), draft);
  await write(doc.uri, edited);
  assert.equal((await files.localChanges()).found[0].key, draft.key);
  assert.deepEqual(calls, []);
  workspace.close(doc);
  assert.equal(files.lookup(doc.uri), undefined);
});

test("recover a category only in secret storage until the new entity is adopted", async () => {
  const { files, reload, state, secrets } = fixture();
  const category = { id: "cat-1", name: "Evening lights" };
  const doc = await files.openNew(
    home,
    "automation",
    submitted,
    "Hall",
    category,
  );
  assert.deepEqual(files.lookup(doc.uri)?.pendingCategory, category);
  assert.equal(doc.getText(), submitted);
  await write(doc.uri, edited);
  workspace.close(doc);
  assert.doesNotMatch(JSON.stringify([...state]), /cat-1|Evening lights/);
  const restarted = reload();
  const { found } = await restarted.localChanges();
  const restored = await restarted.reopenLocal(found[0]);
  const draft = restarted.lookup(restored.uri)!;
  assert.equal(restored.getText(), edited);
  assert.deepEqual(draft.pendingCategory, category);
  await restarted.adopt(restored.uri, draft, edited, ref, item);
  assert.equal(restarted.lookup(restored.uri)?.pendingCategory, undefined);
  assert.equal(secrets.size, 0);
});

test("a new script still knows what it is called after a restart, without its tab", async () => {
  const { files, reload } = fixture();
  const script = "alias: Two waits\nsequence: []\n";
  const doc = await files.openNew(
    home,
    "script",
    script,
    "Two waits",
    undefined,
    "two_waits",
  );
  workspace.close(doc);

  const restarted = reload();
  const [{ local, text, snapshot }] = await restarted.copies(
    home,
    () => true,
    ({ ref }) => ref.kind === "script",
  );
  assert.equal(text, script);
  assert.equal(snapshot?.calledAs, "two_waits");

  const reopened = await restarted.reopenLocal(local);
  assert.equal(restarted.lookup(reopened.uri)?.calledAs, "two_waits");
});

test("stat on a detached reference does not attach a draft or block an account change", async () => {
  const { files } = fixture();
  const uri = await files.referenceUri(home, ref, item.key);
  const stat = await workspace.provider.stat(uri);
  assert.equal(stat.type, 1);
  assert.equal(files.lookup(uri), undefined);
  assert.equal(await files.hasDrafts(home), false);
});

test("reading a detached reference without opening a tab expires and permits a fresh read", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { files, calls } = fixture();
  const uri = await files.referenceUri(home, ref, item.key);
  const bytes = await workspace.provider.readFile(uri);
  assert.equal(new TextDecoder().decode(bytes), render(item.config));
  t.mock.timers.tick(11_000);
  assert.equal(files.lookup(uri), undefined);
  assert.equal(await files.hasDrafts(home), false);

  const next = await files.referenceUri(home, ref, item.key);
  assert.equal(next.toString(), uri.toString());
  const doc = await workspace.openTextDocument(next);
  assert.equal(doc.getText(), render(item.config));
  assert.deepEqual(calls, [
    ["open", home, ref],
    ["open", home, ref],
  ]);
  workspace.close(doc);
});

test("an opened reference retains its attached draft beyond the transient read timeout", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { files } = fixture();
  const uri = await files.referenceUri(home, ref, item.key);
  await workspace.provider.readFile(uri);
  const doc = await workspace.openTextDocument(uri);
  const draft = files.lookup(uri);
  assert.ok(draft);
  t.mock.timers.tick(11_000);
  assert.equal(files.lookup(uri), draft);
  assert.equal(await files.hasDrafts(home), true);
  workspace.close(doc);
  assert.equal(await files.hasDrafts(home), false);
});

test("the account guard includes clean attached files only until closed", async () => {
  const { files } = fixture();
  const uri = await files.attach(home, ref, item);
  const doc = await workspace.openTextDocument(uri);
  assert.equal(await files.hasDrafts(home), true);
  assert.equal(await files.hasDrafts("https://other.example/"), false);
  workspace.close(doc);
  assert.equal(await files.hasDrafts(home), false);
});

test("a confirmed write after tab closure retires the submitted copy or retains the previous revision", async () => {
  for (const loaded of [true, false]) {
    const { files, api, reload } = fixture();
    const uri = await files.attach(home, ref, item);
    const doc = await workspace.openTextDocument(uri);
    await write(uri, edited);
    const draft = files.lookup(uri)!;
    const tracking = files.trackSave(uri, draft);
    api.save = async () => ({ revision: "r2", loaded, load_error: null });
    await draft.publish(api, edited, () => workspace.close(doc));
    assert.equal(await tracking.persistClosed(), true);
    tracking.dispose();
    const restarted = reload();
    assert.deepEqual((await restarted.localChanges()).found, []);
    const next = await restarted.attach(home, ref, {
      ...item,
      revision: "r2",
      config: { ...item.config, alias: "Evening" },
    });
    const opened = await restarted.openRegistered(next);
    const restored = restarted.lookup(next)!;
    workspace.close(opened);
    assert.equal(restored.snapshot, undefined);
    assert.equal(
      restored.recovery?.previous?.text,
      loaded ? undefined : render(item.config),
    );
  }
});

test("reopening and closing a replacement draft invalidates a late reply even at identical text", async () => {
  const { files, api } = fixture();
  const uri = await files.attach(home, ref, item);
  const doc = await workspace.openTextDocument(uri);
  await write(uri, edited);
  const draft = files.lookup(uri)!;
  const tracking = files.trackSave(uri, draft);
  await draft.publish(api, edited, () => workspace.close(doc));
  const reopened = await workspace.openTextDocument(uri);
  workspace.close(reopened);
  assert.equal(await tracking.persistClosed(), false);
  tracking.dispose();
  assert.equal((await files.localChanges()).found.length, 1);
});

test("large reference searches evict old detached addresses without fetching YAML", async () => {
  const { files, calls } = fixture();
  const first = await files.referenceUri(home, ref, item.key);
  let last = first;
  for (let i = 0; i < 2048; i++)
    last = await files.referenceUri(
      home,
      { kind: "automation", id: "automation.test_" + i },
      "test_" + i,
    );
  await assert.rejects(workspace.provider.stat(first), /Missing file/);
  assert.equal((await workspace.provider.stat(last)).type, 1);
  assert.deepEqual(calls, []);
});

test("automatic Home Assistant YAML leaves local YAML alone", () => {
  fixture();
  const doc = {
    uri: { scheme: "file", path: "/local/configuration.yaml" },
    languageId: "yaml",
  };
  workspace.opened(doc);
  assert.equal(doc.languageId, "yaml");
});

test("breadcrumbs use the name of the home without changing document identity", async () => {
  const { files } = fixture();
  knowConnectedHome({ home, name: "Canal House" });
  const uri = await files.sourceUri(home, ref, item.key);
  assert.equal(uri.path, "/Canal House/automations/hall.yaml");
  knowConnectedHome({ home, name: "North / West" });
  const renamed = await files.sourceUri(home, ref, item.key);
  assert.equal(renamed.authority, uri.authority);
  assert.equal(renamed.path, "/North ∕ West/automations/hall.yaml");
  knowConnectedHome({ home, name: ".." });
  assert.equal(
    (await files.sourceUri(home, ref, item.key)).path,
    "/house.example/automations/hall.yaml",
  );
  const other = await files.sourceUri("https://other.example/", ref, item.key);
  assert.equal(other.path, "/other.example/automations/hall.yaml");
  assert.notEqual(other.authority, uri.authority);
});

test("a failed editor open leaves only the durable recovery copy", async (t) => {
  const { files } = fixture();
  const open = t.mock.method(workspace, "openTextDocument", async () => {
    throw Error("cancelled");
  });
  await assert.rejects(
    files.openNew(home, "automation", submitted),
    /cancelled/,
  );
  const [entry] = (await files.localChanges()).found;
  assert.ok(entry);
  await assert.rejects(files.reopenLocal(entry), /cancelled/);
  for (const call of open.mock.calls)
    assert.equal(files.lookup(call.arguments[0]), undefined);
  open.mock.restore();
  const doc = await files.reopenLocal(entry);
  assert.equal(doc.getText(), submitted);
  workspace.close(doc);
});

test("reopening a newer remote revision retires an obsolete undo copy", async () => {
  const { files, api, reload } = fixture();
  const uri = await files.attach(home, ref, item);
  const doc = await workspace.openTextDocument(uri);
  await write(uri, edited);
  const draft = files.lookup(uri)!;
  api.save = async () => ({ revision: "r2", loaded: false, load_error: null });
  await draft.publish(api, edited);
  await files.persist(uri, draft);
  workspace.close(doc);
  assert.equal(await files.hasDrafts(home), true);
  const restarted = reload();
  const opened = await restarted.openRegistered(
    await restarted.attach(home, ref, { ...item, revision: "r3" }),
  );
  workspace.close(opened);
  assert.equal(await restarted.hasDrafts(home), false);
});

test("looking at a document and closing it again leaves no draft behind", async () => {
  const { files, secrets } = fixture();
  const uri = await files.attach(home, ref, item);
  const doc = await files.openRegistered(uri);
  assert.deepEqual((await files.localChanges()).found, []);
  workspace.close(doc);
  assert.deepEqual((await files.localChanges()).found, []);
  assert.equal(secrets.size, 0);
});
