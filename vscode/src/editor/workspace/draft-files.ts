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
import { restoreDraft, type TabAddress } from "../drafts/restore.ts";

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
  const events = new EventEmitter<FileChangeEvent[]>();
  const folder = workspaceHome(context);
  const mounted = workspaceFiles(folder, startup, (changes) => {
    for (const { type, uri } of changes) {
      if (
        type === FileChangeType.Deleted &&
        !files.get(uri.toString())?.draft.snapshot
      )
        void context.workspaceState.update(tabKey(uri), undefined);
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
  const storageKey = (id: string) => "spook.draft." + id;
  // Serialize SecretStorage updates so a slow local save cannot replace a newer draft.
  let pending = Promise.resolve();
  function persist(uri: Uri, draft: Draft) {
    const id = identity(draft.home, draft.kind, draft.key);
    const snapshot = draft.recovery;
    decorations.fire(uri);
    const write = pending.then(async () => {
      const key = storageKey(await id);
      return snapshot
        ? context.secrets.store(key, JSON.stringify(snapshot))
        : context.secrets.delete(key);
    });
    pending = write.catch(() => {});
    return write;
  }
  const tabKey = (uri: Uri) =>
    "spook.tab." + (mounted.path(uri) ? uri.toString() : uri.authority);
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
    let address =
      addresses.get(key) ?? context.workspaceState.get<TabAddress>(tabKey(uri));
    const native = folder && mounted.path(uri);
    if (native && !address) {
      const entry = await mounted.entry(uri);
      address = { ...entry, uri: key, home: folder.home };
    }
    if (!address || address.uri !== key)
      throw FileSystemError.FileNotFound(uri);
    const id = native
      ? await identity(address.home, address.ref.kind, address.key)
      : uri.authority;
    if (
      native &&
      (address.home !== folder.home ||
        mounted.source(address.home, address.ref)?.toString() !== key)
    )
      throw FileSystemError.FileNotFound(uri);
    await pending;
    const saved = await context.secrets.get(storageKey(id));
    const draft = await restoreDraft(
      address,
      id,
      saved ? JSON.parse(saved) : undefined,
      api,
      startup,
    ).catch((error) => {
      throw FileSystemError.Unavailable(
        error instanceof Error
          ? error.message
          : "Reconnect to Home Assistant to restore this tab.",
      );
    });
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
        !context.workspaceState.get(tabKey(uri))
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
  async function sourceUri(home: string, ref: DocumentRef, storageKey: string) {
    const { kind } = ref;
    const id = await identity(home, kind, storageKey);
    const uri =
      paths.get(id) ??
      mounted.source(home, ref) ??
      Uri.from({
        scheme: "spook",
        authority: id,
        path: `/${new URL(home).host}/${kind}s/${documentFilename(ref)}`,
      });
    return uri;
  }

  async function attach(home: string, ref: DocumentRef, item: ManagedDocument) {
    const uri = await sourceUri(home, ref, item.key);
    const id = await identity(home, ref.kind, item.key);
    paths.set(id, uri);
    const key = uri.toString();
    await pending;
    const saved = await context.secrets.get(storageKey(id));
    const existing = files.get(key);
    if (existing && existing.draft.key !== item.key)
      throw new Error(
        "This file was replaced. Close the old tab before opening it again.",
      );
    if (existing) existing.draft.ref = ref;
    else {
      const draft = new Draft(
        home,
        ref,
        item,
        saved ? JSON.parse(saved) : undefined,
      );
      files.set(key, { draft, mtime: Date.now() });
      if (saved)
        void window.showInformationMessage(
          `Recovered a local draft of ${ref.id}. Compare with Home Assistant before saving.`,
        );
    }
    return uri;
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
      const { home, ref, key } = draft;
      void context.workspaceState.update(tabKey(uri), {
        uri: uri.toString(),
        home,
        ref,
        key,
      } satisfies TabAddress);
    }),
    workspace.onDidCloseTextDocument((doc) => {
      const key = doc.uri.toString();
      if (doc.uri.scheme === "spook-saved") comparisons.delete(key);
      if (doc.uri.scheme === "spook") files.delete(key);
    }),
  );
  const lookup = (uri: Uri) => files.get(uri.toString())?.draft;
  return {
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
