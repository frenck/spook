import { t } from "../../i18n.ts";
import {
  Disposable,
  EventEmitter,
  FileChangeType,
  FilePermission,
  FileSystemError,
  FileType,
  MarkdownString,
  TabInputText,
  TabInputTextDiff,
  type Tab,
  Uri,
  window,
  workspace,
  type ExtensionContext,
  type FileChangeEvent,
  type FileSystemProvider,
} from "vscode";
import type { Away } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";
import { validPath } from "./model.ts";
import { readShared, SharedFileRevoked } from "./protocol.ts";

const scheme = "spook-shared";
const readonlyMessage = () =>
  t("Files shared by Home Assistant are read-only.");

function denyWrite(): never {
  throw FileSystemError.NoPermissions(readonlyMessage());
}

type Grant = {
  uri: Uri;
  path: string;
  mtime: number;
  size: number;
  initial?: Uint8Array;
  refreshPending?: boolean;
  reading?: Promise<Uint8Array>;
};

function addresses({ input }: Tab) {
  if (input instanceof TabInputText) return [input.uri];
  if (input instanceof TabInputTextDiff)
    return [input.original, input.modified];
  return [];
}

export function registerSharedFiles(
  context: ExtensionContext,
  current: () => Remote | undefined,
) {
  const events = new EventEmitter<FileChangeEvent[]>();
  const grants = new Map<string, Grant>();
  const encoder = new TextEncoder();
  let connected: Remote | undefined;
  let authority: string | undefined;
  let away: Away | undefined;

  function check(remote: Remote | undefined, id: string | undefined) {
    if (!workspace.isTrusted)
      throw FileSystemError.NoPermissions(
        t("Trust this workspace to open shared files."),
      );
    if (away && id === authority)
      throw FileSystemError.Unavailable(
        t("{0} is not connected. Try again when it is back.", away.name),
      );
    if (
      !remote ||
      remote !== connected ||
      remote !== current() ||
      !id ||
      id !== authority
    )
      throw FileSystemError.Unavailable(
        t("Reconnect and select this shared file again."),
      );
    return remote;
  }

  function lookup(uri: Uri) {
    const remote = check(connected, uri.authority);
    const file = grants.get(uri.toString());
    if (!file) throw FileSystemError.FileNotFound(uri);
    return { remote, file };
  }

  function revoke(files: Grant[], stale = false) {
    const revoked = new Set(files.map(({ uri }) => uri.toString()));
    for (const key of revoked) grants.delete(key);
    const tabs = window.tabGroups.all.flatMap((group) =>
      group.tabs.filter((tab) =>
        addresses(tab).some(
          (uri) =>
            revoked.has(uri.toString()) ||
            (stale &&
              uri.scheme === scheme &&
              uri.authority !== authority &&
              /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(
                uri.authority,
              )),
        ),
      ),
    );
    if (files.length)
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
      if (file.reading) return file.reading;
      file.reading = readShared(remote, file.path).then((text) => {
        if (lookup(uri).file !== file)
          throw FileSystemError.Unavailable(
            t("The shared file changed. Open it again."),
          );
        const bytes = encoder.encode(text);
        file.size = bytes.byteLength;
        return bytes;
      });
      try {
        return await file.reading;
      } catch (error) {
        if (
          error instanceof SharedFileRevoked &&
          grants.get(uri.toString()) === file
        )
          revoke([file]);
        throw error;
      } finally {
        delete file.reading;
        if (file.refreshPending && grants.get(uri.toString()) === file) {
          delete file.refreshPending;
          refresh([file]);
        }
      }
    },
    readDirectory() {
      throw FileSystemError.NoPermissions(
        t("Select an individual shared file in Spook."),
      );
    },
    createDirectory: denyWrite,
    writeFile: denyWrite,
    delete: denyWrite,
    rename: denyWrite,
  };

  function update(remote?: Remote, lost?: Away) {
    // A drop takes no access away. The open text stays, and only the home
    // can say afterwards whether it still shares the file.
    away = connected && lost;
    if (away) return;
    if (remote && remote !== connected && remote.home === connected?.home) {
      connected = remote;
      return refresh();
    }

    const changed = connected !== remote;
    if (changed) {
      connected = remote;
      authority = remote ? crypto.randomUUID() : undefined;
    }
    // Restored tabs from a previous extension host have no local grant.
    revoke(changed ? [...grants.values()] : [], true);
  }

  function refresh(files: Iterable<Grant> = grants.values()) {
    if (!connected || connected !== current() || !workspace.isTrusted) return;
    const changes: FileChangeEvent[] = [];
    for (const file of files) {
      if (file.reading) {
        file.refreshPending = true;
        continue;
      }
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
        t("Select a shared file from the list."),
      );
    const uri = Uri.from({ scheme, authority, path: "/" + path });
    const key = uri.toString();
    let file = grants.get(key);
    if (file) {
      // VS Code reuses the open document without calling readFile again.
      refresh([file]);
    } else {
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
      if (grants.get(key) === file) release(uri);
      throw error;
    } finally {
      delete file.initial;
    }
  }

  function release(uri: Uri) {
    if (uri.scheme !== scheme || !grants.has(uri.toString())) return;
    // Changing the language closes the document while keeping the tab.
    if (
      !window.tabGroups.all.some((group) =>
        group.tabs.some((tab) =>
          addresses(tab).some((open) => open.toString() === uri.toString()),
        ),
      )
    )
      grants.delete(uri.toString());
  }

  context.subscriptions.push(
    events,
    workspace.registerFileSystemProvider(scheme, provider, {
      isCaseSensitive: true,
      isReadonly: new MarkdownString(readonlyMessage()),
    }),
    workspace.onDidCloseTextDocument(({ uri }) => release(uri)),
    window.tabGroups.onDidChangeTabs(({ closed }) => {
      for (const tab of closed) addresses(tab).forEach(release);
    }),
    new Disposable(() => update()),
  );
  return { update, open, refresh: () => refresh() };
}
