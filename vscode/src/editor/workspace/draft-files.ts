import { t } from "../../i18n.ts";
import { joinedHomes } from "../../connection/joined.ts";
import {
  homeAddress,
  homeName,
  onHomeNames,
} from "../../connection/home-name.ts";
import {
  commands,
  Disposable,
  EventEmitter,
  FileChangeType,
  FileSystemError,
  FileType,
  languages,
  type TextDocument,
  Uri,
  window,
  workspace,
  type ExtensionContext,
  type FileChangeEvent,
  type FileSystemProvider,
} from "vscode";
import {
  Draft,
  type DocumentRef,
  type EditorAPI,
  identity,
  render,
  type ManagedDocument,
  type PendingCategory,
  type Snapshot,
} from "../drafts/draft.ts";

import { workspaceHome } from "./home-workspace.ts";
import { quotesLike } from "../yaml/write.ts";
import { workspaceFiles } from "./workspace-files.ts";
import { documentFilename } from "./explorer-model.ts";
import { editorText } from "./editor-text.ts";
import { recoveryStore } from "../drafts/recovery-store.ts";
import {
  longAgo,
  restoreDraft,
  validTime,
  type LocalDraft,
  type TabAddress,
} from "../drafts/restore.ts";

// Keep several full reference searches available to Peek without retaining
// every detached URI for the lifetime of the extension host.
const referenceLimit = 2048;
// How far behind the stored time of an edit may be while somebody types.
const editTimeStep = 60_000;
const encode = new TextEncoder();
const decode = new TextDecoder("utf-8", { fatal: true });

function readonlyOperation(): never {
  throw FileSystemError.NoPermissions(
    t("Use Home in the Home Assistant sidebar to manage these items."),
  );
}

function tellLeftBehind(drafts: TabAddress[]) {
  if (!drafts.length) return;
  const show = t("Show Local Drafts");
  void window
    .showInformationMessage(
      drafts.length === 1
        ? t(
            "{0} has a draft from both addresses of this home. Both are under Local Drafts. Compare them, and discard the one you do not need.",
            drafts[0].ref.id,
          )
        : t(
            "{0} items have a draft from both addresses of this home. All of them are under Local Drafts. Compare them, and discard the ones you do not need.",
            drafts.length,
          ),
      show,
    )
    .then((choice) => {
      if (choice) void commands.executeCommand("spook.showLocalChanges");
    });
}

// VS Code owns saving the local buffer. Only the explicit command holds a
// reference to the editor API and can publish changes to Home Assistant.
export function registerFiles(
  context: ExtensionContext,
  api: EditorAPI,
  startup?: () => Promise<unknown>,
) {
  const storage = recoveryStore(context, joinedHomes(context.globalState));
  void storage.moved.then(tellLeftBehind, () => undefined);
  const events = new EventEmitter<FileChangeEvent[]>();
  const folder = workspaceHome(context);
  const mounted = workspaceFiles(folder, startup, (changes) => {
    for (const { type, uri } of changes) {
      const replaced =
        type === FileChangeType.Created &&
        mounted.listed(uri)?.key !== storage.tab(tabKey(uri))?.key;
      if (type === FileChangeType.Deleted || replaced)
        void storage
          .forget(tabKey(uri))
          .catch(() =>
            window.showWarningMessage(
              t("Could not update the local draft list."),
            ),
          );
    }
    events.fire(changes);
  });
  const decorations = new EventEmitter<Uri>();
  const files = new Map<string, { draft: Draft; mtime: number }>();
  const initialized = new WeakSet<TextDocument>();
  const comparisons = new Map<string, string>();
  function file(uri: Uri) {
    const item = files.get(uri.toString());
    if (!item) throw FileSystemError.FileNotFound(uri);
    return item;
  }
  const tabKey = (uri: Uri) =>
    mounted.path(uri) ? uri.toString() : uri.authority;
  function tabAddress(uri: Uri, { home, ref, key }: Draft): TabAddress {
    return { uri: uri.toString(), home, ref, key };
  }
  function persist(uri: Uri, draft: Draft) {
    // An action can give the draft the text that is in the editor by now.
    const doc = openDocument(uri.toString());
    const at = doc && typed.get(doc);
    if (at !== undefined && doc?.getText() === draft.text) draft.edited = at;

    decorations.fire(uri);
    // Typing can go on while Home Assistant saves and gives a new revision.
    const typing = unsavedDocument(uri.toString());
    if (typing && settled.has(typing)) noteBase(uri, draft);
    return storage.persist(tabAddress(uri, draft), draft);
  }
  // Invalidate a late reply as soon as another tab starts reading the same
  // recovery copy, even if it uses a different URI or has already closed again.
  const publishing = new Set<Draft>();
  function readRecovery(
    id: string,
    home: string,
    ref: DocumentRef,
    key: string,
  ) {
    for (const draft of publishing)
      if (
        draft.home === home &&
        draft.kind === ref.kind &&
        draft.key === key &&
        !Array.from(files.values()).some((entry) => entry.draft === draft)
      )
        publishing.delete(draft);
    return storage.read(id);
  }

  // A clean undo copy ceases to apply once Home Assistant moves on.
  // Compare inside the storage queue so a more recent edit always wins.
  function retirePrevious(uri: Uri, draft: Draft, saved?: Snapshot) {
    if (!saved?.previous || saved.text !== saved.base || draft.recovery) return;
    void storage
      .persistIfUnchanged(
        tabAddress(uri, draft),
        draft,
        saved,
        () => !draft.recovery,
      )
      .catch(() =>
        window.showWarningMessage(t("Could not update the local draft list.")),
      );
  }

  function trackSave(uri: Uri, draft: Draft) {
    const expected = draft.recovery;
    publishing.add(draft);
    return {
      async persistClosed() {
        const current = () =>
          publishing.has(draft) && !files.has(uri.toString());
        if (!expected || !current()) return false;
        const updated = await storage.persistIfUnchanged(
          tabAddress(uri, draft),
          draft,
          expected,
          current,
        );
        if (updated) decorations.fire(uri);
        return updated;
      },
      dispose() {
        publishing.delete(draft);
      },
    };
  }

  // Home Assistant refused to create this draft. If its tab was closed and
  // opened again meanwhile, that tab has a draft of its own with newer edits.
  async function creationRejected(uri: Uri, draft: Draft) {
    const id = await identity(draft.home, draft.kind, draft.key);
    const tab = paths.get(id) ?? uri;
    const open = files.get(tab.toString())?.draft;
    if (open === draft) return persist(uri, draft);
    if (open) {
      if (open.key !== draft.key || open.revision !== "creating") return;
      open.revision = "";
      return persist(tab, open);
    }
    // It can also have closed once more, with newer edits in the copy.
    const kept = await storage.read(id);
    if (kept?.revision !== "creating") return;
    const { home, ref, key } = draft;
    await storage.persistIfUnchanged(
      tabAddress(uri, draft),
      new Draft(home, ref, { key, snapshot: { ...kept, revision: "" } }),
      kept,
      () => !files.has(tab.toString()),
    );
    decorations.fire(uri);
  }

  // References can point at unopened tabs. Keep their addresses in memory
  // and read the actual draft only when VS Code requests a file.
  const addresses = new Map<string, TabAddress>();
  async function referenceUri(
    home: string,
    ref: DocumentRef,
    key: string,
    local?: LocalDraft,
  ) {
    // A recovered file may share a mounted filename with a replacement.
    // Keep references bound to the identity that supplied the matched text.
    let uri: Uri;
    if (local || key.startsWith("new:")) {
      const id = await identity(home, ref.kind, key);
      if (
        local &&
        (local.home !== home || local.id !== id || local.key !== key)
      )
        throw FileSystemError.FileNotFound();
      const existing = paths.get(id);
      uri =
        existing && lookup(existing)?.key === key
          ? existing
          : detachedUri(key.startsWith("new:") ? "new-" + id : id, home, ref);
      const registered = storage.tab(tabKey(uri));
      if (registered && registered.key !== key)
        throw FileSystemError.FileNotFound(uri);
    } else uri = await sourceUri(home, ref, key);
    if (!mounted.path(uri)) {
      const path = uri.toString();
      addresses.delete(path);
      addresses.set(path, { uri: path, home, ref, key });
      if (addresses.size > referenceLimit)
        addresses.delete(addresses.keys().next().value!);
    }
    return uri;
  }
  // VS Code reads the bytes before it tells us a document opened. A search
  // preview or a filesystem consumer may never open a document at all.
  const pending = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; id: string }
  >();
  function claim(key: string) {
    clearTimeout(pending.get(key)?.timer);
    pending.delete(key);
  }
  function awaitDocument(key: string, id: string) {
    claim(key);
    const timer = setTimeout(() => {
      pending.delete(key);
      if (
        workspace.textDocuments.some(
          (doc) => !doc.isClosed && doc.uri.toString() === key,
        )
      )
        return;
      files.delete(key);
      if (paths.get(id)?.toString() === key) paths.delete(id);
    }, 10_000);
    pending.set(key, { timer, id });
  }
  const restoring = new Map<string, Promise<void>>();
  async function restore(uri: Uri) {
    const key = uri.toString();
    let address =
      addresses.get(key) ?? (await storage.restorableTab(tabKey(uri)));
    const native = folder && mounted.path(uri);
    if (native && !address) {
      const entry = await mounted.entry(uri);
      address = { ...entry, uri: key, home: folder.home };
    }
    if (!address || address.uri !== key)
      throw FileSystemError.FileNotFound(uri);
    // The tab keeps its address when its home goes on under another key.
    const id = await identity(address.home, address.ref.kind, address.key);
    if (
      native &&
      (address.home !== folder.home ||
        mounted.source(address.home, address.ref)?.toString() !== key)
    )
      throw FileSystemError.FileNotFound(uri);
    const saved = await readRecovery(
      id,
      address.home,
      address.ref,
      address.key,
    );
    const draft = await restoreDraft(address, id, saved, api, startup).catch(
      (error) => {
        throw FileSystemError.Unavailable(
          error instanceof Error
            ? error.message
            : t("Reconnect to Home Assistant to restore this tab."),
        );
      },
    );
    if (files.has(key)) return;
    const now = storage.tab(tabKey(uri));
    if (draft.isNew && now && now.key !== draft.key)
      throw FileSystemError.Unavailable(
        t("This draft was already created. Open its saved item instead."),
      );
    const existing = paths.get(id);
    if (
      existing &&
      existing.toString() !== key &&
      files.has(existing.toString())
    )
      throw FileSystemError.Unavailable(
        t(
          "This document is already open. Close its other tab before reopening it here.",
        ),
      );
    retirePrevious(uri, draft, saved);
    paths.set(id, uri);
    files.set(key, { draft, mtime: Date.now() });
    awaitDocument(key, id);
  }

  function openDocument(key: string) {
    return (workspace.textDocuments ?? []).find(
      (doc) => !doc.isClosed && doc.uri.toString() === key,
    );
  }

  function unsavedDocument(key: string) {
    const doc = openDocument(key);
    return doc?.isDirty ? doc : undefined;
  }

  // Documents that showed the text of their draft. Any other unsaved text was
  // brought back by VS Code after a window reload, without reading the file.
  const settled = new WeakSet<TextDocument>();
  // When somebody last typed in a document. Opening it, saving it, or getting
  // a new version from Home Assistant is not an edit.
  const typed = new WeakMap<TextDocument, number>();
  // Drafts of such text, until VS Code saves it. A read gives the saved version.
  const recovered = new Map<Draft, ManagedDocument | undefined>();
  // What VS Code last wrote. Any other text in a draft came from an action.
  const written = new WeakMap<Draft, string>();
  const shows = (doc: TextDocument, text: string) =>
    editorText(doc.getText()) === editorText(text);

  // Its draft must keep the revision the typing started from, never today's.
  async function recoverTyping(doc: TextDocument) {
    const { uri } = doc;
    const key = uri.toString();
    const known = files.get(key)?.draft;
    const address =
      (await storage.restorableTab(tabKey(uri))) ??
      (known && tabAddress(uri, known));
    if (!address || address.uri !== key)
      throw FileSystemError.FileNotFound(uri);
    const { home, ref } = address;
    const id = await identity(home, ref.kind, address.key);
    const saved = await readRecovery(id, home, ref, address.key);
    if (doc.isClosed) return;
    // A copy without edits only holds the previous version, for undoing a save.
    const staged =
      saved &&
      (saved.text !== saved.base || saved.revision === address.revision);
    if (!staged && address.key.startsWith("new:"))
      throw FileSystemError.FileNotFound(uri);
    const existing = paths.get(id)?.toString();
    if (existing && existing !== key && files.has(existing))
      throw FileSystemError.Unavailable(
        t(
          "This document is already open. Close its other tab before reopening it here.",
        ),
      );
    // An unknown revision matches nothing, so saving asks for a comparison.
    const snapshot = staged
      ? saved
      : { text: doc.getText(), revision: address.revision ?? "" };
    const draft = new Draft(home, ref, { key: address.key, snapshot });
    if (!staged) recovered.set(draft, undefined);
    settled.add(doc);
    // Somebody may have typed on while this was read.
    if (!typed.has(doc) && validTime(address.edited))
      typed.set(doc, address.edited);
    paths.set(id, uri);
    // VS Code compares this time with its backup. Saving checks for changes in
    // Home Assistant itself, so never claim that this file is newer.
    files.set(key, { draft, mtime: 0 });
    decorations.fire(uri);
    opened(doc);
  }

  const recovering = new Map<string, Promise<void>>();
  function recover(doc: TextDocument) {
    const key = doc.uri.toString();
    let task = recovering.get(key);
    if (!task) {
      // A search may be reading the file. That must not decide the revision.
      task = Promise.resolve(restoring.get(key))
        .catch(() => undefined)
        .then(() => recoverTyping(doc))
        .finally(() => recovering.delete(key));
      recovering.set(key, task);
    }
    return task;
  }

  async function load(uri: Uri) {
    const key = uri.toString();
    const typing = unsavedDocument(key);
    if (typing && !settled.has(typing)) return recover(typing);
    if (files.has(key)) return;
    let loading = restoring.get(key);
    if (!loading) {
      loading = restore(uri).finally(() => restoring.delete(key));
      restoring.set(key, loading);
    }
    await loading;
  }

  // Reverting recovered typing leaves a document like any other.
  function reverted(doc: TextDocument, draft: Draft) {
    const item = recovered.get(draft);
    if (!item) return;
    const text = quotesLike(render(item.config), doc.getText());
    if (!shows(doc, text)) return;
    recovered.delete(draft);
    draft.reset(item, text);
    decorations.fire(doc.uri);
  }

  async function resolveFile(uri: Uri) {
    await load(uri);
    return file(uri);
  }

  function changed(uri: Uri) {
    const item = file(uri);
    item.mtime = Math.max(Date.now(), item.mtime + 1);
    events.fire([{ type: FileChangeType.Changed, uri }]);
  }
  const provider: FileSystemProvider = {
    onDidChangeFile: events.event,
    watch: () => new Disposable(() => {}),
    async stat(uri) {
      if (mounted.directory(uri))
        return { type: FileType.Directory, ctime: 0, mtime: 0, size: 0 };
      const key = uri.toString();
      const open = files.get(key);
      if (!open) {
        const address =
          addresses.get(key) ?? (await storage.restorableTab(tabKey(uri)));
        if (!address && mounted.path(uri)) await mounted.entry(uri);
        else if (address?.uri !== key) throw FileSystemError.FileNotFound(uri);
        // As with mounted entries, only a read needs the actual YAML.
        return { type: FileType.File, ctime: 0, mtime: 0, size: 0 };
      }
      const { draft, mtime } = open;
      return {
        type: FileType.File,
        ctime: 0,
        mtime,
        size: encode.encode(draft.fileText).length,
      };
    },
    async readFile(uri) {
      const { draft } = await resolveFile(uri);
      const key = uri.toString();
      const awaiting = pending.get(key);
      if (awaiting) awaitDocument(key, awaiting.id);
      if (recovered.has(draft)) {
        const item = await draft.remote(api);
        if (recovered.has(draft)) recovered.set(draft, item);
        return encode.encode(render(item.config));
      }
      return encode.encode(draft.fileText);
    },
    async writeFile(uri, content) {
      if (unsavedDocument(uri.toString())) await load(uri);
      const item = file(uri);
      const { draft } = item;
      claim(uri.toString());
      const before = {
        text: draft.text,
        edited: draft.edited,
        written: written.get(draft),
        typing: recovered.has(draft),
        saved: recovered.get(draft),
      };
      recovered.delete(draft);
      const text = decode.decode(content);
      if (text !== draft.text) {
        const doc = openDocument(uri.toString());
        draft.edited = doc ? typed.get(doc) : Date.now();
      }
      draft.text = text;
      draft.editorChanged(draft.text, true);
      written.set(draft, draft.text);
      try {
        await persist(uri, draft);
      } catch (error) {
        // The text is still unsaved in the editor. A file that gives it back
        // anyway would pass for saved, and be gone after a restart.
        if (files.get(uri.toString()) === item && draft.text === text) {
          draft.text = before.text;
          draft.edited = before.edited;
          if (before.written === undefined) written.delete(draft);
          else written.set(draft, before.written);
          if (before.typing) recovered.set(draft, before.saved);
          decorations.fire(uri);
        }
        throw error;
      }
      if (files.get(uri.toString()) === item) changed(uri);
    },
    readDirectory: mounted.readDirectory,
    createDirectory: readonlyOperation,
    delete: readonlyOperation,
    rename: readonlyOperation,
  };

  const paths = new Map<string, Uri>();

  // One segment of the path. The authority says which document it is, so an
  // open one keeps the name its home had.
  function breadcrumb(home: string) {
    const name = homeName(home).replace(/[/\\]+/g, "∕");
    return name === "." || name === ".." ? homeAddress(home) : name;
  }
  function detachedUri(id: string, home: string, ref: DocumentRef) {
    return Uri.from({
      scheme: "spook",
      authority: id,
      path: `/${breadcrumb(home)}/${ref.kind}s/${documentFilename(ref)}`,
    });
  }

  async function sourceUri(home: string, ref: DocumentRef, key: string) {
    const id = await identity(home, ref.kind, key);
    return (
      paths.get(id) ?? mounted.source(home, ref) ?? detachedUri(id, home, ref)
    );
  }

  async function hasDrafts(home?: string) {
    const attached = () => {
      for (const { draft } of files.values())
        if (home === undefined || draft.home === home) return true;
      return false;
    };
    return attached() || (await storage.hasDrafts(home)) || attached();
  }

  async function localChanges(
    cache?: Map<string, LocalDraft | null>,
    home?: string,
    missing?: LocalDraft[],
  ) {
    const open = workspace.textDocuments.flatMap((doc) => {
      const draft = lookup(doc.uri);
      return draft && (home === undefined || draft.home === home)
        ? [
            {
              draft,
              dirty: doc.isDirty,
              text: cache && doc.isDirty ? doc.getText() : undefined,
              edited: lastEdited(doc, draft),
            },
          ]
        : [];
    });
    return storage.list(open, cache, home, missing);
  }

  // Two homes are about to become one, and then a document has one draft.
  // Typing lives in its tab only, so what was typed in the same document of
  // both becomes a local draft first. The next start then keeps the two apart.
  async function keepBoth(from: string, into: string) {
    const { found } = await localChanges();
    const item = (kind: string, key: string) => JSON.stringify([kind, key]);
    const changedIn = (home: string) =>
      new Set(
        found
          .filter((entry) => entry.home === home)
          .map(({ ref, key }) => item(ref.kind, key)),
      );
    const [one, other] = [changedIn(from), changedIn(into)];

    for (const doc of workspace.textDocuments) {
      const draft = doc.isDirty && lookup(doc.uri);
      if (!draft || (draft.home !== from && draft.home !== into)) continue;
      const changed = item(draft.kind, draft.key);
      if (one.has(changed) && other.has(changed) && !(await doc.save()))
        return false;
    }
    return true;
  }

  async function forgetMissing(entry: LocalDraft) {
    const current = () =>
      !Array.from(files.values()).some(
        ({ draft }) =>
          draft.home === entry.home &&
          draft.kind === entry.ref.kind &&
          draft.key === entry.key,
      );
    const removed = await storage.forgetMissing(entry, current);
    if (removed) decorations.fire(detachedUri(entry.id, entry.home, entry.ref));
    return removed;
  }

  function release(key: string) {
    claim(key);
    const draft = files.get(key)?.draft;
    if (draft) recovered.delete(draft);
    files.delete(key);
    for (const [id, path] of paths)
      if (path.toString() === key) paths.delete(id);
  }

  async function openRegistered(uri: Uri) {
    const key = uri.toString();
    const item = files.get(key);
    try {
      return await workspace.openTextDocument(uri);
    } catch (error) {
      if (
        item &&
        files.get(key) === item &&
        !workspace.textDocuments.some(
          (doc) => !doc.isClosed && doc.uri.toString() === key,
        )
      ) {
        release(key);
      }
      throw error;
    }
  }

  async function reopenLocal({ home, ref, key, id }: LocalDraft) {
    const live = () =>
      workspace.textDocuments.find((doc) => {
        const draft = lookup(doc.uri);
        return (
          draft?.home === home && draft.kind === ref.kind && draft.key === key
        );
      });
    const active = live();
    if (active) return active;
    const snapshot = await readRecovery(id, home, ref, key);
    const opened = live();
    if (opened) return opened;
    if (!snapshot || snapshot.text === snapshot.base)
      throw new Error(t("This draft is no longer saved locally."));
    // Do not resolve a possibly reused mounted filename through the live catalog.
    const pending = key.startsWith("new:");
    const mountedUri = !pending && mounted.source(home, ref);
    const uri =
      mountedUri &&
      (await storage.restorableTab(tabKey(mountedUri)))?.key === key &&
      !files.has(mountedUri.toString())
        ? mountedUri
        : detachedUri(pending ? "new-" + id : id, home, ref);
    const registered = storage.tab(tabKey(uri));
    if (pending && registered && registered.key !== key)
      throw new Error(
        t("This draft was already created. Open its saved item instead."),
      );
    if (!files.has(uri.toString())) {
      paths.set(id, uri);
      files.set(uri.toString(), {
        draft: new Draft(home, ref, { key, snapshot }),
        mtime: Date.now(),
      });
    }
    return openRegistered(uri);
  }

  async function openNew(
    home: string,
    kind: DocumentRef["kind"],
    text: string,
    label?: string,
    pendingCategory?: PendingCategory,
    calledAs?: string,
  ) {
    const key = "new:" + crypto.randomUUID();
    const ref = { kind, id: label || "New " + kind };
    const id = await identity(home, kind, key);
    const uri = detachedUri("new-" + id, home, ref);
    const draft = new Draft(home, ref, {
      key,
      snapshot: {
        revision: "",
        text,
        pendingCategory,
        calledAs,
        edited: Date.now(),
      },
    });
    await persist(uri, draft);
    paths.set(id, uri);
    files.set(uri.toString(), { draft, mtime: Date.now() });
    return openRegistered(uri);
  }

  // VS Code keeps the original tab URI. Subsequent saves must use the
  // registered entity and revision, including after a window reload. Gives the
  // draft that goes on, with everything that was typed since.
  async function adopt(
    uri: Uri,
    previous: Draft,
    submitted: string,
    ref: DocumentRef,
    item: ManagedDocument,
  ) {
    const { home } = previous;
    const id = await identity(home, ref.kind, item.key);
    const old = await identity(home, ref.kind, previous.key);
    const asSaved = ({ text, edited }: Pick<Draft, "text" | "edited">) =>
      new Draft(home, ref, item, {
        revision: item.revision,
        text,
        base: submitted,
        edited,
      });
    const tab = () => paths.get(old) ?? uri;
    const waiting = () => {
      const open = files.get(tab().toString());
      return open?.draft.key === previous.key ? open : undefined;
    };

    // The item can have a draft already, from a tab of its own. Neither of the
    // two may go over the other, so both stay under Local Drafts.
    const other = await storage.read(id).catch(() => undefined);
    let draft: Draft | undefined;
    try {
      if (other && other.text !== other.base)
        throw new Error("This item has a draft of its own");

      // The tab can close, open again and close once more while the home makes
      // the item. So go on until nothing newer is left at the old address.
      for (let moved = false; !moved;) {
        const open = waiting();
        const kept = open ? undefined : await storage.read(old);
        const place = tab();
        draft = asSaved(open?.draft ?? kept ?? previous);
        if (open) {
          draft.busy = true;
          open.draft = draft;
          paths.delete(old);
          paths.set(id, place);
        }
        await persist(place, draft);
        await rememberBase(place, draft);

        if (open) await storage.remove(old);
        moved =
          !!open ||
          (await storage.removeIfUnchanged(old, kept, () => !waiting()));
      }
    } catch {
      void window.showWarningMessage(
        t(
          "Created {0} in Home Assistant. VS Code couldn't finish updating local recovery. Keep a copy of any further edits before closing this window.",
          ref.id,
        ),
      );
    } finally {
      if (draft) draft.busy = false;
    }
    return draft;
  }

  async function discard(uri: Uri, draft: Draft) {
    const id = await identity(draft.home, draft.kind, draft.key);
    const open = files.get(uri.toString());
    if (
      !draft.isNew ||
      (open && open.draft !== draft) ||
      storage.tab(tabKey(uri))?.key !== draft.key
    )
      return;
    await storage.remove(id);
    await storage.forget(tabKey(uri));
    paths.delete(id);
    files.delete(uri.toString());
    decorations.fire(uri);
    events.fire([{ type: FileChangeType.Deleted, uri }]);
  }

  async function attach(home: string, ref: DocumentRef, item: ManagedDocument) {
    const uri = await sourceUri(home, ref, item.key);
    const id = await identity(home, ref.kind, item.key);
    const key = uri.toString();
    if (unsavedDocument(key)) await load(uri);
    const saved = await readRecovery(id, home, ref, item.key);
    const existing = files.get(key);
    if (existing && existing.draft.key !== item.key)
      throw new Error(
        t("This file was replaced. Close the old tab before opening it again."),
      );
    paths.set(id, uri);
    if (existing) existing.draft.ref = ref;
    else {
      const draft = new Draft(home, ref, item, saved);
      retirePrevious(uri, draft, saved);
      files.set(key, { draft, mtime: Date.now() });
      awaitDocument(key, id);
      // For one from long ago, the status bar says how old it is.
      if (saved && saved.text !== saved.base && !longAgo(saved.edited))
        void window.showInformationMessage(
          t(
            "Recovered a local draft of {0}. Compare with Home Assistant before saving.",
            ref.id,
          ),
        );
    }
    return uri;
  }

  function originalComparison(uri: Uri, text: string) {
    const original = uri.with({
      scheme: "spook-saved",
      query: "original-" + crypto.randomUUID(),
    });
    comparisons.set(original.toString(), text);
    return original;
  }

  // Without another text to put it next to, it goes next to the draft.
  function comparison(uri: Uri, item: ManagedDocument, beside?: string) {
    const saved = uri.with({ scheme: "spook-saved", query: item.revision });
    const key = uri.toString();
    const other =
      beside ??
      openDocument(key)?.getText() ??
      files.get(key)?.draft.fileText ??
      "";
    comparisons.set(saved.toString(), quotesLike(render(item.config), other));
    return saved;
  }

  function opened(doc: TextDocument) {
    const { uri } = doc;
    if (uri.scheme !== "spook") return;
    const draft = files.get(uri.toString())?.draft;
    if (!draft) {
      // Without a tab address there is nothing to restore. Saving says so.
      if (doc.isDirty) void recover(doc).catch(() => undefined);
      return;
    }
    if (!doc.isDirty && shows(doc, draft.fileText)) settled.add(doc);
    // VS Code reopens the same document when its language changes. Apply
    // our default once and respect a subsequent manual language choice.
    if (initialized.has(doc)) return;
    initialized.add(doc);
    if (doc.languageId === "yaml" || doc.languageId === "plaintext")
      void languages.setTextDocumentLanguage(doc, "spook-yaml").then(
        undefined,
        () => undefined, // The editor may have closed in the meantime.
      );
    claim(uri.toString());
    addresses.delete(uri.toString());
    if (settled.has(doc)) noteBase(uri, draft);
  }

  function lastEdited(doc: TextDocument, draft: Draft) {
    return doc.isDirty ? typed.get(doc) : draft.edited;
  }

  // Writes to storage at the first edit after a new revision, and after that
  // once in a while, so a window reload also brings back when it was edited.
  function rememberBase(uri: Uri, draft: Draft) {
    const { revision, key } = draft;
    // A new document can have taken this filename. The address is its own now.
    const listed = mounted.listed(uri);
    if (listed && listed.key !== key) return;
    const stored = storage.tab(tabKey(uri));
    const known = stored?.key === key && stored.revision === revision;
    const doc = unsavedDocument(uri.toString());
    const edited = doc && typed.get(doc);
    const recent =
      edited === undefined ||
      (validTime(stored?.edited) &&
        Math.abs(edited - stored.edited) < editTimeStep);
    if (known && recent) return;
    return storage.remember(tabKey(uri), {
      ...tabAddress(uri, draft),
      revision,
      ...(edited !== undefined && { edited }),
    });
  }

  // For when nothing waits for it. Without a revision, saving after a window
  // reload asks for a comparison, so nothing gets lost when this fails.
  function noteBase(uri: Uri, draft: Draft) {
    void rememberBase(uri, draft)?.catch(() => undefined);
  }

  function edited(doc: TextDocument, contentChanged: boolean) {
    const { uri } = doc;
    if (uri.scheme !== "spook") return;
    const draft = files.get(uri.toString())?.draft;
    // The first key can arrive before VS Code calls the document unsaved.
    if (contentChanged) typed.set(doc, Date.now());
    if (!doc.isDirty) {
      if (!draft) return;
      reverted(doc, draft);
      if (shows(doc, draft.fileText)) {
        settled.add(doc);
        typed.delete(doc);
      }
    } else if (draft && settled.has(doc)) noteBase(uri, draft);
    else void recover(doc).catch(() => undefined);
  }

  // Undo during a save can bring back a version that was saved before. VS Code
  // then sees no unsaved changes and never writes it, so the draft would keep
  // the undone text. The file time stays the same: with a newer one, VS Code
  // could refuse the next save.
  function saved(doc: TextDocument) {
    const { uri } = doc;
    if (uri.scheme !== "spook" || doc.isDirty) return;
    const draft = files.get(uri.toString())?.draft;
    if (!draft || draft.fileText !== written.get(draft)) return;
    if (shows(doc, draft.fileText)) return;

    draft.text = doc.getText();
    draft.edited = Date.now();
    written.set(draft, draft.text);
    void persist(uri, draft).catch(() =>
      window.showWarningMessage(t("Could not update the local draft list.")),
    );
  }

  context.subscriptions.push(
    mounted,
    {
      dispose() {
        for (const { timer } of pending.values()) clearTimeout(timer);
        pending.clear();
        addresses.clear();
      },
    },
    events,
    decorations,
    // The tooltip of a draft says which home it is for.
    onHomeNames(() => {
      for (const key of files.keys()) decorations.fire(Uri.parse(key));
    }),
    window.registerFileDecorationProvider({
      onDidChangeFileDecorations: decorations.event,
      provideFileDecoration(uri) {
        if (uri.scheme !== "spook") return;
        const draft = files.get(uri.toString())?.draft;
        if (draft?.snapshot) {
          return {
            badge: "M",
            tooltip: t("Not saved to {0} yet", homeName(draft.home)),
          };
        }
        return;
      },
    }),
    workspace.registerFileSystemProvider("spook", provider, {
      isCaseSensitive: true,
    }),
    workspace.registerTextDocumentContentProvider("spook-saved", {
      provideTextDocumentContent: (uri) => comparisons.get(uri.toString()),
    }),
    workspace.onDidOpenTextDocument(opened),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) =>
      edited(document, contentChanges.length > 0),
    ),
    workspace.onDidSaveTextDocument(saved),
    workspace.onDidCloseTextDocument((doc) => {
      // Changing language mode reopens the same, still-live document.
      if (doc.isClosed === false) return;
      const key = doc.uri.toString();
      if (doc.uri.scheme === "spook-saved") comparisons.delete(key);
      if (doc.uri.scheme === "spook") {
        release(key);
      }
    }),
  );
  const lookup = (uri: Uri) => files.get(uri.toString())?.draft;
  // Tabs with unsaved typing can be back before this extension starts.
  for (const doc of workspace.textDocuments ?? []) if (doc.isDirty) opened(doc);
  return {
    openNew,
    openRegistered,
    retirePrevious,
    adopt,
    discard,
    hasDrafts,
    localChanges,
    keepBoth,
    lastEdited,
    forgetMissing,
    copies: storage.copies,
    dashboardCopies: storage.dashboardCopies,
    onDraftChange: decorations.event,
    reopenLocal,
    originalComparison,
    attach,
    sourceUri,
    referenceUri,
    file,
    persist,
    trackSave,
    creationRejected,
    comparison,
    lookup,
    mounted,
    changed,
  };
}

export type DraftFiles = ReturnType<typeof registerFiles>;
