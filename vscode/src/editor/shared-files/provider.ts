import {
  Disposable,
  EventEmitter,
  FileChangeType,
  FilePermission,
  FileSystemError,
  FileType,
  MarkdownString,
  TabInputText,
  Uri,
  window,
  workspace,
  type ExtensionContext,
  type FileChangeEvent,
  type FileSystemProvider,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import { validPath } from "./model.ts";
import { readShared } from "./protocol.ts";

const scheme = "spook-shared";
const readonlyMessage = "Files shared by Home Assistant are read-only.";

function denyWrite(): never {
  throw FileSystemError.NoPermissions(readonlyMessage);
}

type Grant = {
  uri: Uri;
  path: string;
  mtime: number;
  size: number;
  initial?: Uint8Array;
};

export function registerSharedFiles(
  context: ExtensionContext,
  current: () => Remote | undefined,
) {
  const events = new EventEmitter<FileChangeEvent[]>();
  const grants = new Map<string, Grant>();
  const encoder = new TextEncoder();
  let connected: Remote | undefined;
  let authority: string | undefined;

  function check(remote: Remote | undefined, id: string | undefined) {
    if (!workspace.isTrusted)
      throw FileSystemError.NoPermissions(
        "Trust this workspace to open shared files.",
      );
    if (
      !remote ||
      remote !== connected ||
      remote !== current() ||
      !id ||
      id !== authority
    )
      throw FileSystemError.Unavailable(
        "Reconnect and select this shared file again.",
      );
    return remote;
  }

  function lookup(uri: Uri) {
    const remote = check(connected, uri.authority);
    const file = grants.get(uri.toString());
    if (!file) throw FileSystemError.FileNotFound(uri);
    return { remote, file };
  }

  function revoke(files: Grant[]) {
    if (!files.length) return;
    const revoked = new Set(files.map(({ uri }) => uri.toString()));
    for (const key of revoked) grants.delete(key);
    const tabs = window.tabGroups.all.flatMap((group) =>
      group.tabs.filter(
        (tab) =>
          tab.input instanceof TabInputText &&
          revoked.has(tab.input.uri.toString()),
      ),
    );
    events.fire(
      files.map(({ uri }) => ({ uri, type: FileChangeType.Deleted })),
    );
    // A deleted file can otherwise stay visible in a read-only editor.
    if (tabs.length)
      void window.tabGroups.close(tabs, true).then(undefined, () => {});
  }

  const provider: FileSystemProvider = {
    onDidChangeFile: events.event,
    watch: () => new Disposable(() => {}),
    stat(uri) {
      const { file } = lookup(uri);
      return {
        type: FileType.File,
        permissions: FilePermission.Readonly,
        ctime: 0,
        mtime: file.mtime,
        size: file.size,
      };
    },
    async readFile(uri) {
      const { file, remote } = lookup(uri);
      if (file.initial) {
        const bytes = file.initial;
        delete file.initial;
        return bytes;
      }
      const version = file.mtime;
      let text: string;
      try {
        text = await readShared(remote, file.path);
      } catch (error) {
        if (grants.get(uri.toString()) === file && version === file.mtime)
          revoke([file]);
        throw error;
      }
      if (lookup(uri).file !== file || version !== file.mtime)
        throw FileSystemError.Unavailable(
          "The shared file changed. Open it again.",
        );
      const bytes = encoder.encode(text);
      file.size = bytes.byteLength;
      return bytes;
    },
    readDirectory() {
      throw FileSystemError.NoPermissions(
        "Select an individual shared file in Spook.",
      );
    },
    createDirectory: denyWrite,
    writeFile: denyWrite,
    delete: denyWrite,
    rename: denyWrite,
  };

  function update(remote?: Remote) {
    if (connected === remote) return;

    connected = remote;
    authority = remote ? crypto.randomUUID() : undefined;
    revoke([...grants.values()]);
  }

  function refresh() {
    if (!connected || connected !== current() || !workspace.isTrusted) return;
    const changes: FileChangeEvent[] = [];
    for (const file of grants.values()) {
      file.mtime = Math.max(Date.now(), file.mtime + 1);
      delete file.initial;
      changes.push({ uri: file.uri, type: FileChangeType.Changed });
    }
    if (changes.length) events.fire(changes);
  }

  async function open(remote: Remote, path: string) {
    check(remote, authority);
    if (!validPath(path))
      throw FileSystemError.NoPermissions(
        "Select a shared file from the list.",
      );
    const uri = Uri.from({ scheme, authority, path: "/" + path });
    const key = uri.toString();
    let file = grants.get(key);
    if (!file) {
      // Only a successful explicit selection can grant access. Hand the
      // initial bytes to VS Code once, without fetching the same file twice.
      const initial = encoder.encode(await readShared(remote, path));
      check(remote, uri.authority);
      file = grants.get(key);
      if (!file) {
        file = {
          uri,
          path,
          mtime: Date.now(),
          size: initial.byteLength,
          initial,
        };
        grants.set(key, file);
      }
    }
    try {
      const doc = await workspace.openTextDocument(uri);
      if (lookup(uri).file === file)
        await window.showTextDocument(doc, { preview: false });
    } catch (error) {
      if (grants.get(key) === file) grants.delete(key);
      throw error;
    } finally {
      delete file.initial;
    }
  }

  context.subscriptions.push(
    events,
    workspace.registerFileSystemProvider(scheme, provider, {
      isCaseSensitive: true,
      isReadonly: new MarkdownString(readonlyMessage),
    }),
    workspace.onDidCloseTextDocument(({ uri }) => {
      if (uri.scheme === scheme) grants.delete(uri.toString());
    }),
    new Disposable(() => update()),
  );
  return { update, open, refresh };
}
