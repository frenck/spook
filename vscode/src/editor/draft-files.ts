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
} from "./draft.ts";

import { documentFilename } from "./explorer-model.ts";
import { restoreDraft, type TabAddress } from "./restore.ts";

const encode = new TextEncoder();
const decode = new TextDecoder("utf-8", { fatal: true });

function readonlyOperation(): never {
  throw FileSystemError.NoPermissions("Open a document through Spook.");
}

// VS Code owns saving the local buffer. Only the explicit command holds a
// reference to the editor API and can publish changes to Home Assistant.
export function registerFiles(
  context: ExtensionContext,
  api: EditorAPI,
  startup?: () => Promise<unknown>,
) {
  const events = new EventEmitter<FileChangeEvent[]>();
  const decorations = new EventEmitter<Uri>();
  const files = new Map<string, { draft: Draft; mtime: number }>();
  const comparisons = new Map<string, string>();
  function file(uri: Uri) {
    const item = files.get(uri.toString());
    if (!item) throw FileSystemError.FileNotFound(uri);
    return item;
  }
  const storageKey = (uri: Uri) => "spook.draft." + uri.authority;
  // Serialize SecretStorage updates so a slow local save cannot replace a newer draft.
  let pending = Promise.resolve();
  function persist(uri: Uri, draft: Draft) {
    const key = storageKey(uri);
    const snapshot = draft.snapshot;
    decorations.fire(uri);
    const write = pending.then(() =>
      snapshot
        ? context.secrets.store(key, JSON.stringify(snapshot))
        : context.secrets.delete(key),
    );
    pending = write.catch(() => {});
    return write;
  }
  const tabKey = (uri: Uri) => "spook.tab." + uri.authority;
  const restoring = new Map<string, Promise<void>>();
  async function restore(uri: Uri) {
    const key = uri.toString();
    const address = context.workspaceState.get<TabAddress>(tabKey(uri));
    if (!address || address.uri !== key)
      throw FileSystemError.FileNotFound(uri);
    await pending;
    const saved = await context.secrets.get(storageKey(uri));
    const draft = await restoreDraft(
      address,
      uri.authority,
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
    paths.set(uri.authority, uri);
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

  const provider: FileSystemProvider = {
    onDidChangeFile: events.event,
    watch: () => new Disposable(() => {}),
    async stat(uri) {
      const { draft, mtime } = await resolveFile(uri);
      return {
        type: FileType.File,
        ctime: 0,
        mtime,
        size: encode.encode(draft.text).length,
      };
    },
    readFile: async (uri) => encode.encode((await resolveFile(uri)).draft.text),
    async writeFile(uri, content) {
      const item = file(uri);
      item.draft.text = decode.decode(content);
      await persist(uri, item.draft);
      item.mtime = Math.max(Date.now(), item.mtime + 1);
      events.fire([{ type: FileChangeType.Changed, uri }]);
    },
    readDirectory: () => [],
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
      Uri.from({
        scheme: "spook",
        authority: id,
        path: `/${new URL(home).host}/${kind}s/${documentFilename(ref)}`,
      });
    return uri;
  }

  async function attach(home: string, ref: DocumentRef, item: ManagedDocument) {
    const uri = await sourceUri(home, ref, item.key);
    paths.set(uri.authority, uri);
    const key = uri.toString();
    await pending;
    const saved = await context.secrets.get(storageKey(uri));
    const existing = files.get(key);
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
  return { attach, sourceUri, file, persist, comparison, lookup };
}
