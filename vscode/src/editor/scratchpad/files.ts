import {
  Disposable,
  EventEmitter,
  type FileChangeEvent,
  FileChangeType,
  FileSystemError,
  type FileSystemProvider,
  FileType,
  type Tab,
  TabInputText,
  type TextDocument,
  Uri,
  window,
  workspace,
} from "vscode";

import { t } from "../../i18n.ts";
import { isScratch, scratchPath, scratchScheme } from "./address.ts";
import type { Scratch, ScratchStore } from "./store.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function scratchUri(
  { id, name }: Pick<Scratch, "id" | "name">,
  from?: string,
) {
  const label = name ?? t("Scratch") + (from ? " · " + from : "");
  return Uri.from({
    scheme: scratchScheme,
    authority: id,
    path: scratchPath(label),
  });
}

// The file in a tab, when it is open as text.
export function tabUri({ input }: Tab) {
  return input instanceof TabInputText ? input.uri : undefined;
}

export function scratchTabs(id?: string) {
  return window.tabGroups.all
    .flatMap(({ tabs }) => tabs)
    .filter((tab): tab is Tab & { input: TabInputText } => {
      const uri = tabUri(tab);
      return (
        !!uri && isScratch(uri) && (id === undefined || uri.authority === id)
      );
    });
}

// Scratches as files, so VS Code opens, saves and restores them by itself.
export function scratchFiles(
  store: ScratchStore,
  // Another window wrote in the same scratch. Its text is a scratch too now.
  onTheirs: (theirs: Scratch) => void,
) {
  const changes = new EventEmitter<FileChangeEvent[]>();
  // What this window has of a scratch, for as long as it is open. VS Code only
  // sees a newer text together with its time, so it never has to ask which of
  // the two is right.
  const seen = new Map<string, { text: string; at: number }>();

  async function scratchAt({ authority }: Uri) {
    const scratch = await store.read(authority);
    if (!scratch) throw FileSystemError.FileNotFound();
    return scratch;
  }

  const refused = () => {
    throw FileSystemError.NoPermissions();
  };
  const provider: FileSystemProvider = {
    onDidChangeFile: changes.event,
    watch: () => new Disposable(() => {}),
    async stat(uri) {
      const { text, at } = seen.get(uri.authority) ?? (await scratchAt(uri));
      const size = encoder.encode(text).length;
      return { type: FileType.File, ctime: 0, mtime: at, size };
    },
    async readFile(uri) {
      const { text, at } = seen.get(uri.authority) ?? (await scratchAt(uri));
      seen.set(uri.authority, { text, at });
      return encoder.encode(text);
    },
    async writeFile(uri, content) {
      const id = uri.authority;
      const text = decoder.decode(content);
      const { scratch, theirs } = await store.write(
        id,
        text,
        seen.get(id)?.text,
      );
      seen.set(id, { text, at: scratch.at });
      if (theirs) onTheirs(theirs);
    },
    readDirectory: () => [],
    createDirectory: refused,
    delete: refused,
    rename: refused,
  };

  // Read what another window wrote. An unsaved text stays, and store.write()
  // tells the two apart when it is saved.
  async function refresh() {
    for (const doc of workspace.textDocuments) {
      const { uri } = doc;
      const known = isScratch(uri) && seen.get(uri.authority);
      if (!known || doc.isDirty) continue;
      // What cannot be read now stays as it is, and saving it says why.
      const now = await store.read(uri.authority).catch(() => undefined);
      if (!now || doc.isDirty || now.text === known.text) continue;
      seen.set(uri.authority, { text: now.text, at: now.at });
      changes.fire([{ type: FileChangeType.Changed, uri }]);
    }
  }

  // With another name it is open twice for a moment.
  function forget({ uri }: TextDocument) {
    const open = workspace.textDocuments.some(
      (doc) =>
        !doc.isClosed &&
        isScratch(doc.uri) &&
        doc.uri.authority === uri.authority &&
        doc.uri.toString() !== uri.toString(),
    );
    if (isScratch(uri) && !open) seen.delete(uri.authority);
  }

  return Disposable.from(
    changes,
    workspace.registerFileSystemProvider(scratchScheme, provider, {
      isCaseSensitive: true,
    }),
    workspace.onDidCloseTextDocument(forget),
    store.onDidChange(() => void refresh()),
    // A tab of a browser does not hear about the others.
    window.onDidChangeWindowState(({ focused }) => {
      if (focused) void refresh();
    }),
  );
}
