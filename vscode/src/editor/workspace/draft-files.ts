import {
  Disposable,
  EventEmitter,
  FileChangeType,
  FileSystemError,
  FileType,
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
} from "../drafts/draft.ts";

import { workspaceHome } from "./home-workspace.ts";
import { workspaceFiles } from "./workspace-files.ts";
import { documentFilename } from "./explorer-model.ts";
import { recoveryStore } from "../drafts/recovery-store.ts";
import {
  restoreDraft,
  type LocalDraft,
  type TabAddress,
} from "../drafts/restore.ts";

const encode = new TextEncoder();
const decode = new TextDecoder("utf-8", { fatal: true });

function readonlyOperation(): never {
  throw FileSystemError.NoPermissions(
    "Use the Spook actions in the Explorer context menu to manage Home Assistant documents.",
  );
}

// VS Code owns saving the local buffer. Only the explicit command holds a
// reference to the editor API and can publish changes to Home Assistant.
export function registerFiles(
  context: ExtensionContext,
  api: EditorAPI,
  startup?: () => Promise<unknown>,
) {
  const storage = recoveryStore(context);
  const events = new EventEmitter<FileChangeEvent[]>();
  const folder = workspaceHome(context);
  const mounted = workspaceFiles(folder, startup, (changes) => {
    for (const { type, uri } of changes) {
      if (type === FileChangeType.Deleted)
        void storage
          .forget(tabKey(uri))
          .catch(() =>
            window.showWarningMessage("Could not update the local draft list."),
          );
    }
    events.fire(changes);
  });
  const decorations = new EventEmitter<Uri>();
  const files = new Map<string, { draft: Draft; mtime: number }>();
  const comparisons = new Map<string, string>();
  function file(uri: Uri) {
    const item = files.get(uri.toString());
    if (!item) throw FileSystemError.FileNotFound(uri);
    return item;
  }
  const tabKey = (uri: Uri) =>
    mounted.path(uri) ? uri.toString() : uri.authority;
  function address(uri: Uri, { home, ref, key }: Draft): TabAddress {
    return { uri: uri.toString(), home, ref, key };
  }
  function persist(uri: Uri, draft: Draft) {
    decorations.fire(uri);
    return storage.persist(address(uri, draft), draft);
  }
  // References can point at unopened tabs. Keep their addresses in memory
  // and read the actual draft only when VS Code requests a file.
  const addresses = new Map<string, TabAddress>();
  async function referenceUri(home: string, ref: DocumentRef, key: string) {
    const uri = await sourceUri(home, ref, key);
    if (!mounted.path(uri))
      addresses.set(uri.toString(), { uri: uri.toString(), home, ref, key });
    return uri;
  }
  const restoring = new Map<string, Promise<void>>();
  async function restore(uri: Uri) {
    const key = uri.toString();
    let address = addresses.get(key) ?? storage.tab(tabKey(uri));
    const native = folder && mounted.path(uri);
    if (native && !address) {
      const entry = await mounted.entry(uri);
      address = { ...entry, uri: key, home: folder.home };
    }
    if (!address || address.uri !== key)
      throw FileSystemError.FileNotFound(uri);
    const id =
      native || uri.authority.startsWith("new-")
        ? await identity(address.home, address.ref.kind, address.key)
        : uri.authority;
    if (
      native &&
      (address.home !== folder.home ||
        mounted.source(address.home, address.ref)?.toString() !== key)
    )
      throw FileSystemError.FileNotFound(uri);
    const saved = await storage.read(id);
    const draft = await restoreDraft(address, id, saved, api, startup).catch(
      (error) => {
        throw FileSystemError.Unavailable(
          error instanceof Error
            ? error.message
            : "Reconnect to Home Assistant to restore this tab.",
        );
      },
    );
    if (files.has(key)) return;
    paths.set(id, uri);
    files.set(key, { draft, mtime: Date.now() });
  }

  async function resolveFile(uri: Uri) {
    const key = uri.toString();
    if (!files.has(key)) {
      let loading = restoring.get(key);
      if (!loading) {
        loading = restore(uri).finally(() => restoring.delete(key));
        restoring.set(key, loading);
      }
      await loading;
    }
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
      if (
        mounted.path(uri) &&
        !files.has(uri.toString()) &&
        !storage.tab(tabKey(uri))
      ) {
        await mounted.entry(uri);
        return { type: FileType.File, ctime: 0, mtime: 0, size: 0 };
      }
      const { draft, mtime } = await resolveFile(uri);
      return {
        type: FileType.File,
        ctime: 0,
        mtime,
        size: encode.encode(draft.fileText).length,
      };
    },
    async readFile(uri) {
      const { draft } = await resolveFile(uri);
      return encode.encode(draft.fileText);
    },
    async writeFile(uri, content) {
      const item = file(uri);
      item.draft.text = decode.decode(content);
      item.draft.editorChanged(item.draft.text, true);
      await persist(uri, item.draft);
      if (files.get(uri.toString()) === item) changed(uri);
    },
    readDirectory: mounted.readDirectory,
    createDirectory: readonlyOperation,
    delete: readonlyOperation,
    rename: readonlyOperation,
  };

  const paths = new Map<string, Uri>();
  function detachedUri(id: string, home: string, ref: DocumentRef) {
    return Uri.from({
      scheme: "spook",
      authority: id,
      path: `/${new URL(home).host}/${ref.kind}s/${documentFilename(ref)}`,
    });
  }

  async function sourceUri(home: string, ref: DocumentRef, key: string) {
    const id = await identity(home, ref.kind, key);
    return (
      paths.get(id) ?? mounted.source(home, ref) ?? detachedUri(id, home, ref)
    );
  }

  async function localChanges() {
    const open = workspace.textDocuments.flatMap((doc) => {
      const draft = lookup(doc.uri);
      return draft ? [{ draft, dirty: doc.isDirty }] : [];
    });
    return storage.list(open);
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
    const snapshot = await storage.read(id);
    const opened = live();
    if (opened) return opened;
    if (!snapshot || snapshot.text === snapshot.base)
      throw new Error("This draft is no longer saved locally.");
    // Do not resolve a possibly reused mounted filename through the live catalog.
    const pending = key.startsWith("new:");
    const mountedUri = !pending && mounted.source(home, ref);
    const uri =
      mountedUri &&
      storage.tab(tabKey(mountedUri))?.key === key &&
      !files.has(mountedUri.toString())
        ? mountedUri
        : detachedUri(pending ? "new-" + id : id, home, ref);
    if (!files.has(uri.toString())) {
      paths.set(id, uri);
      files.set(uri.toString(), {
        draft: new Draft(home, ref, { key, snapshot }),
        mtime: Date.now(),
      });
    }
    return workspace.openTextDocument(uri);
  }

  async function openNew(
    home: string,
    kind: "automation" | "script",
    text: string,
    label?: string,
  ) {
    const key = "new:" + crypto.randomUUID();
    const ref = { kind, id: label || "New " + kind };
    const id = await identity(home, kind, key);
    const uri = detachedUri("new-" + id, home, ref);
    const draft = new Draft(home, ref, {
      key,
      snapshot: { revision: "", text },
    });
    await persist(uri, draft);
    paths.set(id, uri);
    files.set(uri.toString(), { draft, mtime: Date.now() });
    return workspace.openTextDocument(uri);
  }

  // VS Code keeps the original tab URI. Subsequent saves must use the
  // registered entity and revision, including after a window reload.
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
    const open = files.get(uri.toString());
    const latest = open?.draft.key === previous.key ? open.draft : previous;
    const draft = new Draft(home, ref, item, {
      revision: item.revision,
      text: latest.text,
      base: submitted,
    });
    if (open?.draft === latest) open.draft = draft;
    paths.delete(old);
    paths.set(id, uri);
    await storage.remember(tabKey(uri), address(uri, draft));
    await persist(uri, draft);
    await storage.remove(old);
  }

  async function discard(uri: Uri, draft: Draft) {
    if (!draft.isNew || files.get(uri.toString())?.draft !== draft) return;
    const id = await identity(draft.home, draft.kind, draft.key);
    await storage.remove(id);
    await storage.forget(tabKey(uri));
    paths.delete(id);
    files.delete(uri.toString());
    events.fire([{ type: FileChangeType.Deleted, uri }]);
  }

  async function attach(home: string, ref: DocumentRef, item: ManagedDocument) {
    const uri = await sourceUri(home, ref, item.key);
    const id = await identity(home, ref.kind, item.key);
    paths.set(id, uri);
    const key = uri.toString();
    const saved = await storage.read(id);
    const existing = files.get(key);
    if (existing && existing.draft.key !== item.key)
      throw new Error(
        "This file was replaced. Close the old tab before opening it again.",
      );
    if (existing) existing.draft.ref = ref;
    else {
      const draft = new Draft(home, ref, item, saved);
      files.set(key, { draft, mtime: Date.now() });
      if (saved && saved.text !== saved.base)
        void window.showInformationMessage(
          `Recovered a local draft of ${ref.id}. Compare with Home Assistant before saving.`,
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

  function comparison(uri: Uri, item: ManagedDocument) {
    const saved = uri.with({ scheme: "spook-saved", query: item.revision });
    comparisons.set(saved.toString(), render(item.config));
    return saved;
  }

  context.subscriptions.push(
    mounted,
    events,
    decorations,
    window.registerFileDecorationProvider({
      onDidChangeFileDecorations: decorations.event,
      provideFileDecoration(uri) {
        if (uri.scheme !== "spook") return;
        const draft = files.get(uri.toString())?.draft;
        if (draft?.snapshot) {
          return {
            badge: "M",
            tooltip: `Local changes pending on ${draft.home}`,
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
    workspace.onDidOpenTextDocument(({ uri }) => {
      if (uri.scheme !== "spook") return;
      const draft = files.get(uri.toString())?.draft;
      if (!draft) return;
      void storage.remember(tabKey(uri), address(uri, draft));
    }),
    workspace.onDidCloseTextDocument((doc) => {
      const key = doc.uri.toString();
      if (doc.uri.scheme === "spook-saved") comparisons.delete(key);
      if (doc.uri.scheme === "spook") files.delete(key);
    }),
  );
  const lookup = (uri: Uri) => files.get(uri.toString())?.draft;
  return {
    openNew,
    adopt,
    discard,
    localChanges,
    reopenLocal,
    originalComparison,
    attach,
    sourceUri,
    referenceUri,
    file,
    persist,
    comparison,
    lookup,
    mounted,
    changed,
  };
}

export type DraftFiles = ReturnType<typeof registerFiles>;
