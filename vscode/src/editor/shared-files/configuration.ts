import { t } from "../../i18n.ts";
import {
  Disposable,
  env,
  UIKind,
  EventEmitter,
  FileChangeType,
  FilePermission,
  FileSystemError,
  FileType,
  TabInputText,
  TabInputTextDiff,
  Uri,
  window,
  workspace,
  type ExtensionContext,
  type FileChangeEvent,
  type FileSystemProvider,
  type TextDocument,
} from "vscode";
import type { Away } from "../../connection/away.ts";
import { homeBreadcrumb } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { editorText } from "../workspace/editor-text.ts";
import { workspaceHome } from "../workspace/home-workspace.ts";
import { remoteSaveStatus } from "./save-status.ts";
import { configurationPath } from "./model.ts";
import {
  listGrants,
  changeDirectory,
  moveConfiguration,
  saveConfiguration,
  readShared,
  SharedFileRevoked,
} from "./protocol.ts";

const scheme = "spook-config";
const message = () =>
  t(
    "This operation is read-only. Check writable and managed_directories in spook-workspace.json.",
  );
function deny(): never {
  throw FileSystemError.NoPermissions(message());
}

async function digest(bytes: Uint8Array<ArrayBuffer>) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}

const basePrefix = "spook.sharedBase.";

type ConfigurationListener = (changes: readonly FileChangeEvent[]) => void;

export function registerConfigurationFiles(
  context: ExtensionContext,
  current: () => Remote | undefined,
  startup?: () => Promise<unknown>,
  onFilesChanged?: ConfigurationListener,
) {
  const folder = workspaceHome(context, scheme);
  if (folder) {
    const update = configurationProvider(
      context,
      current,
      folder,
      startup,
      undefined,
      onFilesChanged,
    );
    return Object.assign(update, {
      reported: () => undefined,
      hasDirtyRepair: () => false,
    });
  }

  // A standalone repair must not mount a workspace, link unrelated local
  // files, or grant access to any other path via a guessed URI.
  let standalone:
    | {
        home: string;
        root: Uri;
        paths: Set<string>;
        update: (remote?: Remote, away?: Away) => void;
      }
    | undefined;
  const subscriptions: ExtensionContext["subscriptions"] = [];
  const dispose = () => {
    standalone?.update();
    standalone = undefined;
    for (const item of subscriptions.splice(0)) item.dispose();
  };
  context.subscriptions.push(new Disposable(dispose));
  function update(remote?: Remote, away?: Away) {
    if (remote && standalone && standalone.home !== remote.home) dispose();
    else standalone?.update(remote, away);
  }
  function reported(path: string) {
    const remote = current();
    if (!remote || !workspace.isTrusted || !configurationPath(path)) return;
    if (!standalone) {
      const home = remote.home;
      const root = Uri.from({
        scheme,
        authority: "repair-" + crypto.randomUUID(),
        path: "/" + homeBreadcrumb(home, remote) + "/config",
      });
      const paths = new Set<string>();
      const update = configurationProvider(
        { subscriptions },
        current,
        { home, root },
        undefined,
        paths,
      );
      standalone = { home, root, paths, update };
      update(remote);
    }
    if (standalone.home !== remote.home) return;
    standalone.paths.add(path);
    return Uri.joinPath(standalone.root, path);
  }
  // Disconnect keeps a dirty buffer for the next sign-in. Match the authority
  // that issued it even when there is no longer a current connection.
  function hasDirtyRepair(home?: string) {
    const source = standalone;
    return (
      !!source &&
      (!home || home === source.home) &&
      workspace.textDocuments.some(
        ({ isDirty, uri }) =>
          isDirty &&
          uri.scheme === scheme &&
          uri.authority === source.root.authority,
      )
    );
  }
  return Object.assign(update, { reported, hasDirtyRepair });
}

function configurationProvider(
  context: Pick<ExtensionContext, "subscriptions"> &
    Partial<Pick<ExtensionContext, "workspaceState">>,
  current: () => Remote | undefined,
  { root, home }: { root: Uri; home: string },
  startup?: () => Promise<unknown>,
  permitted?: Set<string>,
  onFilesChanged?: ConfigurationListener,
) {
  // VS Code reads folder settings through the provider. Keep these defaults
  // local to a dedicated desktop configuration window. No settings from the
  // home are read, and no user settings or real configuration files change.
  const settings =
    !permitted && env.uiKind === UIKind.Desktop && !env.remoteName
      ? new TextEncoder().encode(
          JSON.stringify({
            "terminal.integrated.defaultProfile.osx": "Home Assistant",
            "terminal.integrated.defaultProfile.linux": "Home Assistant",
            "terminal.integrated.defaultProfile.windows": "Home Assistant",
          }),
        )
      : undefined;
  const events = new EventEmitter<FileChangeEvent[]>();
  if (onFilesChanged) context.subscriptions.push(events.event(onFilesChanged));
  let connected: Remote | undefined;
  // This home dropped. What it gave stays, until it is back or says goodbye.
  let away: Away | undefined;
  let generation = 0;
  const initialTime = Date.now();
  let revision = initialTime;
  const modified = new Map<string, number>();
  let pending: ReturnType<typeof listGrants> | undefined;
  let pendingRevisions = false;
  // Every managed folder is visible. Only Explorer-created ones have a revision.
  let folderVersions = new Map<string, string | undefined>();
  const versions = new Map<string, string>();
  // Search can read newer bytes before either the watcher or the editor sees them.
  // null means a closed file changed and its next reader will supply the hash.
  const notified = new Map<string, string | null>();
  // Opaque listing hints only. Saves still require the original content hash.
  const markers = new Map<string, string>();
  const pendingReload = new Map<string, { hash: string; text: string }>();
  // What an open editor last wrote, until VS Code reports that save as done.
  const written = new Map<string, string>();
  // VS Code brings back unsaved typing after a window reload, without reading
  // the file again. Remember which content that typing started from, for as
  // long as there is any.
  const storage = context.workspaceState;
  const baseKey = (path: string) => basePrefix + root.toString() + "/" + path;
  const remembered = new Map<string, string>();
  function rememberBase(path: string) {
    const hash = versions.get(path);
    if (!storage || !hash || remembered.get(path) === hash) return;
    remembered.set(path, hash);
    void storage.update(baseKey(path), hash);
  }
  function forgetBase(path: string) {
    if (!storage || (!remembered.delete(path) && !storage.get(baseKey(path))))
      return;
    void storage.update(baseKey(path), undefined);
  }
  // What a search or the project index read before the editor opened a file
  // that may have unsaved typing. That read must not become its base.
  const served = new Map<string, string>();
  function restoreBase(path: string, doc = openDocument(path)) {
    const hash = storage?.get<string>(baseKey(path));
    if (!hash || !doc || (remembered.has(path) && versions.has(path))) return;
    const read = served.get(path);
    served.delete(path);
    // The restored text can show up before VS Code marks it as unsaved.
    if (!doc.isDirty && read === editorText(doc.getText()))
      return forgetBase(path);
    versions.set(path, hash);
    remembered.set(path, hash);
    notified.set(path, hash);
    // The save itself checks for changes in Home Assistant. A newer time here
    // would make VS Code refuse the save before it gets there.
    modified.set(path, 0);
  }
  // Watcher baseline only. Access is always checked against the fresh listing.
  let grants = new Map<string, boolean>();
  let initialized = false;
  const saving = new Set<string>();
  const sizes = new Map<string, number>();
  const owns = (uri: Uri) =>
    uri.scheme === scheme &&
    uri.authority.toLowerCase() === root.authority.toLowerCase() &&
    !uri.query &&
    !uri.fragment &&
    (uri.path === root.path || uri.path.startsWith(root.path + "/"));
  function relative(uri: Uri) {
    if (!owns(uri)) throw FileSystemError.FileNotFound();
    return uri.path.slice(root.path.length + 1);
  }
  // Keep the most recent listing separate from the watcher's change baseline.
  let listed = new Map<string, boolean>();
  const showDestination = remoteSaveStatus(context, (uri) =>
    connected?.home === home &&
    current() === connected &&
    owns(uri) &&
    listed.get(relative(uri))
      ? connected
      : undefined,
  );
  function check(
    remote: Remote | undefined,
    expected: number,
  ): asserts remote is Remote {
    if (!workspace.isTrusted) throw FileSystemError.NoPermissions();
    if (
      !remote ||
      remote !== connected ||
      current() !== remote ||
      remote.home !== home ||
      expected !== generation
    )
      throw FileSystemError.Unavailable(
        t("Reconnect to the home sharing this configuration."),
      );
  }
  async function session() {
    // Never let a save wait for a home that may not come back.
    if (away)
      throw FileSystemError.Unavailable(
        t("{0} is not connected. Try again when it is back.", away.name),
      );
    await startup?.();
    const remote = connected;
    const expected = generation;
    check(remote, expected);
    return { remote, expected };
  }
  async function paths(polling = false) {
    const { remote, expected } = await session();
    // Only coalesce concurrent requests. Never reuse a previous grant.
    const revisions =
      (!initialized || polling) &&
      remote.client.result.capabilities.includes("editor.file_revisions");
    if (!pending || (revisions && !pendingRevisions)) {
      pendingRevisions = revisions;
      pending = listGrants(remote, true, revisions);
    }
    const request = pending;
    try {
      const result = await request;
      check(remote, expected);
      const files = (result.files ?? []).filter(
        (path) => !permitted || permitted.has(path),
      );
      const writable = new Set(result.writable);
      const permissions = new Map(
        files.map((file) => [file, writable.has(file)]),
      );
      if (pending === request) {
        listed = permissions;
        showDestination();
      }
      const directories = permitted ? [] : result.directories;
      const folders = new Map(
        directories.map((path) => [path, result.created.get(path)]),
      );
      if (!initialized) {
        folderVersions = folders;
        if (result.fileRevisions)
          for (const file of files)
            if (!notified.has(file))
              markers.set(file, result.fileRevisions.get(file) ?? "");
        // A reconnect may have kept the baseline for unsaved buffers.
        grants = new Map([...permissions, ...grants]);
        initialized = true;
      }
      return {
        files,
        permissions,
        directories,
        folders,
        fileRevisions: result.fileRevisions,
      };
    } finally {
      if (pending === request) pending = undefined;
    }
  }
  const stat = (path: string, type: FileType, size = 0, writable = false) => ({
    type,
    permissions: writable ? undefined : FilePermission.Readonly,
    ctime: 0,
    mtime: modified.get(path) ?? initialTime,
    size,
  });
  // Share one focused-window timer across watches. Older homes without
  // revision hints rotate through one background file plus the active editor.
  const watches = new Set<{ path: string; recursive: boolean }>();
  let tick: ReturnType<typeof setTimeout> | undefined;
  let focused = window.state?.focused ?? true;
  let polling = false;
  let cursor = 0;
  function watching() {
    return (
      focused &&
      watches.size &&
      workspace.isTrusted &&
      connected?.home === home &&
      current() === connected
    );
  }
  function schedule(delay = 10000) {
    clearTimeout(tick);
    if (!watching() || polling) return;
    tick = setTimeout(async () => {
      if (!watching()) return;
      polling = true;
      try {
        await poll();
      } catch {
        // A temporary connection failure is not a deletion.
      } finally {
        polling = false;
        schedule();
      }
    }, delay);
  }
  function watched(file: string) {
    for (const { path, recursive } of watches) {
      if (path === file) return true;
      const prefix = path ? path + "/" : "";
      if (
        file.startsWith(prefix) &&
        (recursive || !file.slice(prefix.length).includes("/"))
      )
        return true;
    }
    return false;
  }
  function openDocument(file: string) {
    return workspace.textDocuments?.find(
      (doc) => owns(doc.uri) && relative(doc.uri) === file,
    );
  }
  function dirty(file: string) {
    return saving.has(file) || openDocument(file)?.isDirty;
  }
  function notify(changes: FileChangeEvent[]) {
    if (!changes.length) return;
    revision = Math.max(Date.now(), revision + 1);
    for (const { uri, type } of changes) {
      const path = relative(uri);
      if (type === FileChangeType.Deleted) modified.delete(path);
      else modified.set(path, revision);
    }
    events.fire(changes);
  }
  async function poll() {
    const { remote, expected } = await session();
    const start = revision;
    const { files, permissions, folders, fileRevisions } = await paths(true);
    check(remote, expected);
    // A confirmed local operation may have superseded the list while it loaded.
    if (!watching() || revision !== start) return;
    const next = new Map(permissions);
    const changes: FileChangeEvent[] = [];
    for (const [file, write] of grants) {
      if (next.get(file) === write) continue;
      // Defer changes until the buffer is clean. A regrant in the meantime
      // cancels the deletion and leaves the original content hash intact.
      if (dirty(file)) {
        next.set(file, write);
        continue;
      }
      const removed = !next.has(file);
      if (removed) {
        sizes.delete(file);
        notified.delete(file);
        markers.delete(file);
        pendingReload.delete(file);
        versions.delete(file);
      }
      if (watched(file))
        changes.push({
          uri: Uri.joinPath(root, file),
          type: removed ? FileChangeType.Deleted : FileChangeType.Changed,
        });
    }
    for (const file of files)
      if (!grants.has(file) && watched(file) && !dirty(file))
        changes.push({
          uri: Uri.joinPath(root, file),
          type: FileChangeType.Created,
        });
    for (const path of new Set([...folderVersions.keys(), ...folders.keys()])) {
      if (
        watched(path) &&
        !saving.has(path) &&
        (folders.has(path) !== folderVersions.has(path) ||
          folders.get(path) !== folderVersions.get(path))
      ) {
        changes.push({
          uri: Uri.joinPath(root, path),
          type: !folders.has(path)
            ? FileChangeType.Deleted
            : folderVersions.has(path)
              ? FileChangeType.Changed
              : FileChangeType.Created,
        });
      }
    }
    folderVersions = folders;
    grants = next;
    if (changes.length)
      notify([{ uri: root, type: FileChangeType.Changed }, ...changes]);
    const candidates = files.filter(
      (file) => notified.has(file) && watched(file) && !dirty(file),
    );
    if (!candidates.length) return;
    const active = window.activeTextEditor?.document.uri;
    const selected = active && owns(active) ? relative(active) : undefined;
    const batch = new Set<string>();
    if (fileRevisions) {
      // Closed includes need only an invalidation. The indexer will make a
      // fresh authorized read, so avoid downloading each file twice.
      const open = new Set(
        (workspace.textDocuments ?? [])
          .filter((doc) => owns(doc.uri))
          .map((doc) => relative(doc.uri)),
      );
      const invalidated: FileChangeEvent[] = [];
      for (const file of candidates) {
        const marker = fileRevisions.get(file) ?? "";
        if (markers.get(file) === marker) continue;
        // Verify open documents, removals and restorations by content.
        if (
          !marker ||
          !markers.has(file) ||
          notified.get(file) === "" ||
          open.has(file)
        ) {
          batch.add(file);
          continue;
        }
        markers.set(file, marker);
        notified.set(file, null);
        sizes.delete(file);
        invalidated.push({
          uri: Uri.joinPath(root, file),
          type: FileChangeType.Changed,
        });
      }
      notify(invalidated);
    } else {
      markers.clear();
      batch.add(candidates[cursor++ % candidates.length]);
      if (selected && candidates.includes(selected)) batch.add(selected);
    }
    async function verify(file: string) {
      check(remote, expected);
      if (!watching() || !watched(file) || dirty(file)) return;
      const before = notified.get(file);
      try {
        const bytes = new TextEncoder().encode(
          await readShared(remote, file, true),
        );
        return { file, before, hash: await digest(bytes), size: bytes.length };
      } catch (error) {
        // The manifest may still list a removed or no longer shareable file.
        // Keep checking it so that restoring the file is noticed as well.
        if (!(error instanceof SharedFileRevoked)) return;
        return { file, before, hash: "", size: 0 };
      }
    }
    // Overlap remote reads, then reconcile in order against the latest buffers.
    const filesToCheck = [...batch];
    const width = 4;
    for (let i = 0; i < filesToCheck.length; i += width) {
      if (!watching()) return;
      const results = await Promise.all(
        filesToCheck.slice(i, i + width).map(verify),
      );
      check(remote, expected);
      const updates: FileChangeEvent[] = [];
      for (const result of results) {
        if (!result) continue;
        const { file, before, hash, size } = result;
        if (
          !watching() ||
          !watched(file) ||
          dirty(file) ||
          notified.get(file) !== before
        )
          continue;
        if (fileRevisions) markers.set(file, fileRevisions.get(file) ?? "");
        if (hash === before) continue;
        notified.set(file, hash);
        sizes.set(file, size);
        if (!hash) {
          versions.delete(file);
          pendingReload.delete(file);
        }
        updates.push({
          uri: Uri.joinPath(root, file),
          type: !hash
            ? FileChangeType.Deleted
            : before === ""
              ? FileChangeType.Created
              : FileChangeType.Changed,
        });
      }
      notify(updates);
    }
  }
  function parent(path: string) {
    return path.split("/").slice(0, -1).join("/");
  }
  async function folderChange(uri: Uri, remove: boolean) {
    const path = relative(uri);
    if (
      permitted ||
      !configurationPath(path + "/a.yml") ||
      /\.ya?ml$/.test(path) ||
      saving.has(path)
    )
      deny();
    const { remote, expected } = await session();
    const { directories, folders, files } = await paths();
    check(remote, expected);
    if (!directories.includes(parent(path)) || saving.has(path)) deny();
    const base = folders.get(path);
    if (remove) {
      if (!base || folderVersions.get(path) !== base) deny();
      if (
        [...files, ...directories, ...saving].some((item) =>
          item.startsWith(path + "/"),
        ) ||
        workspace.textDocuments.some(
          (doc) =>
            doc.isDirty &&
            owns(doc.uri) &&
            relative(doc.uri).startsWith(path + "/"),
        )
      )
        throw FileSystemError.NoPermissions(
          t("Only empty folders created in Explorer can be removed."),
        );
    } else if (directories.includes(path)) deny();
    saving.add(path);
    try {
      const result = await changeDirectory(remote, path, base);
      check(remote, expected);
      pending = undefined;
      if (remove) folderVersions.delete(path);
      else folderVersions.set(path, result);
      notify([
        { type: remove ? FileChangeType.Deleted : FileChangeType.Created, uri },
      ]);
    } finally {
      saving.delete(path);
    }
  }
  async function move(uri: Uri, to?: Uri) {
    const path = relative(uri);
    const target = to && relative(to);
    if (
      permitted ||
      !configurationPath(path) ||
      dirty(path) ||
      (target !== undefined && (!configurationPath(target) || dirty(target)))
    )
      deny();
    const { remote, expected } = await session();
    const { directories, files, permissions } = await paths();
    check(remote, expected);
    if (
      !directories.includes(parent(path)) ||
      !permissions.get(path) ||
      (target &&
        (!directories.includes(parent(target)) || files.includes(target)))
    )
      deny();
    // An unopened Explorer row has no buffered revision. Read once before
    // requesting the conditional mutation; never refresh a dirty buffer's base.
    const base =
      versions.get(path) ??
      (await digest(
        new TextEncoder().encode(await readShared(remote, path, true)),
      ));
    check(remote, expected);
    if (dirty(path) || (target && dirty(target))) deny();
    saving.add(path);
    if (target) saving.add(target);
    try {
      await moveConfiguration(remote, path, base, target);
      check(remote, expected);
      pending = undefined;
      grants.delete(path);
      listed.delete(path);
      if (target) listed.set(target, true);
      showDestination();
      const changes: FileChangeEvent[] = [
        { type: FileChangeType.Deleted, uri },
      ];
      if (to && target) {
        changes.push({ type: FileChangeType.Created, uri: to });
        grants.set(target, true);
        versions.set(target, base);
        notified.set(target, base);
        sizes.set(target, sizes.get(path) ?? 0);
      }
      versions.delete(path);
      notified.delete(path);
      markers.delete(path);
      pendingReload.delete(path);
      sizes.delete(path);
      notify(changes);
    } finally {
      saving.delete(path);
      if (target) saving.delete(target);
    }
  }
  // An undo while a save is still running can bring back the text of an earlier
  // save. VS Code then calls the file saved, but Home Assistant has the undone
  // text. Let the editor read the file again, so it shows what is really there.
  function saved(doc: TextDocument) {
    if (!owns(doc.uri)) return;
    const path = relative(doc.uri);
    const text = written.get(path);
    written.delete(path);
    if (text === undefined || doc.isDirty || editorText(doc.getText()) === text)
      return;
    notify([{ type: FileChangeType.Changed, uri: doc.uri }]);
  }
  const provider: FileSystemProvider = {
    onDidChangeFile: events.event,
    watch(uri, options) {
      if (!owns(uri)) return new Disposable(() => {});
      const watch = { path: relative(uri), recursive: options.recursive };
      watches.add(watch);
      if (watches.size === 1) schedule();
      return new Disposable(() => {
        watches.delete(watch);
        if (!watches.size) clearTimeout(tick);
      });
    },
    async stat(uri) {
      const path = relative(uri);
      if (!path) return stat(path, FileType.Directory);
      if (settings && path === ".vscode") return stat(path, FileType.Directory);
      if (settings && path === ".vscode/settings.json")
        return stat(path, FileType.File, settings.length);
      const { files, permissions, directories } = await paths();
      restoreBase(path);
      if (files.includes(path))
        return stat(
          path,
          FileType.File,
          sizes.get(path),
          permissions.get(path),
        );
      if (
        directories.includes(path) ||
        [...files, ...directories].some((file) => file.startsWith(path + "/"))
      )
        return stat(path, FileType.Directory, 0, directories.includes(path));
      throw FileSystemError.FileNotFound(uri);
    },
    async readDirectory(uri) {
      const path = relative(uri);
      if (settings && path === ".vscode")
        return [["settings.json", FileType.File]];
      const prefix = path ? path + "/" : "";
      const names = new Map<string, FileType>();
      const { files, directories } = await paths();
      for (const file of [...files, ...directories]) {
        if (!file.startsWith(prefix)) continue;
        const parts = file.slice(prefix.length).split("/");
        names.set(
          parts[0],
          parts.length === 1 && !directories.includes(file)
            ? FileType.File
            : FileType.Directory,
        );
      }
      if (path && !names.size && !directories.includes(path))
        throw FileSystemError.FileNotFound(uri);
      return [...names];
    },
    async readFile(uri) {
      const path = relative(uri);
      if (settings && path === ".vscode/settings.json") return settings.slice();
      if (!configurationPath(path)) throw FileSystemError.FileNotFound(uri);
      const { remote, expected } = await session();
      try {
        // The server checks its current manifest on every read. A prior
        // listing saves a round trip, never authorizes or caches file bytes.
        // Standalone repairs have an additional, local per-document boundary.
        if (permitted && !permitted.has(path))
          throw FileSystemError.FileNotFound(uri);
        if (!listed.has(path)) {
          const { files } = await paths();
          check(remote, expected);
          if (!files.includes(path)) throw FileSystemError.FileNotFound(uri);
        }
        const text = await readShared(remote, path, true);
        check(remote, expected);
        const bytes = new TextEncoder().encode(text);
        const hash = await digest(bytes);
        check(remote, expected);
        // Background reads (diff, search, validation) must never replace a dirty editor's base.
        const doc = workspace.textDocuments?.find(
          (item) => item.uri.toString() === uri.toString(),
        );
        if (!saving.has(path) && !doc?.isDirty) {
          if (
            notified.get(path) == null ||
            (notified.get(path) === "" && !watched(path))
          )
            notified.set(path, hash);
          const shown = editorText(text);
          if (!doc || editorText(doc.getText()) === shown) {
            versions.set(path, hash);
            pendingReload.delete(path);
            if (!doc && storage?.get(baseKey(path))) served.set(path, shown);
          } else {
            pendingReload.set(path, { hash, text: shown });
          }
        } else if (doc?.isDirty && !saving.has(path)) {
          // Revert File reads while the document still counts as unsaved. This
          // becomes the base only if the editor ends up showing it.
          pendingReload.set(path, { hash, text: editorText(text) });
        }
        sizes.set(path, bytes.length);
        return bytes;
      } catch (error) {
        if (expected === generation && notified.get(path) === null) {
          // Retry transient failures on the next poll. A file that no
          // longer passes the sharing policy must be checked for restoration.
          markers.delete(path);
        }
        if (error instanceof SharedFileRevoked) {
          check(remote, expected);
          // A granted include can be missing on the very first scan. Track
          // that failed read so restoring it invalidates the cached project.
          if (!notified.has(path)) notified.set(path, "");
          if (listed.delete(path)) showDestination();
          throw FileSystemError.FileNotFound(uri);
        }
        throw error;
      }
    },
    createDirectory(uri) {
      return folderChange(uri, false);
    },
    async writeFile(uri, bytes, options) {
      const path = relative(uri);
      restoreBase(path);
      const base = versions.get(path);
      const creating = !base && options?.create;
      if (
        (!creating && (!options?.overwrite || !base)) ||
        !configurationPath(path) ||
        saving.has(path)
      )
        deny();
      saving.add(path);
      try {
        if (away)
          throw FileSystemError.Unavailable(
            t(
              "{0} is not connected, so this file is not saved. Your changes stay in the editor. Save again when it is back.",
              away.name,
            ),
          );
        const { remote, expected } = await session();
        const { permissions, files, directories } = await paths();
        check(remote, expected);
        if (creating) {
          if (!directories.includes(parent(path)) || files.includes(path))
            deny();
        } else if (!permissions.get(path) || versions.get(path) !== base)
          deny();
        const result = await saveConfiguration(remote, path, base, bytes);
        check(remote, expected);
        if (openDocument(path))
          written.set(path, editorText(new TextDecoder().decode(bytes)));
        if (creating) {
          pending = undefined;
          grants.set(path, true);
          listed.set(path, true);
          showDestination();
        }
        pendingReload.delete(path);
        versions.set(path, result);
        if (remembered.has(path)) rememberBase(path);
        notified.set(path, result);
        sizes.set(path, bytes.length);
        notify([
          {
            type: creating ? FileChangeType.Created : FileChangeType.Changed,
            uri,
          },
        ]);
      } finally {
        saving.delete(path);
      }
    },
    delete(uri) {
      return configurationPath(relative(uri))
        ? move(uri)
        : folderChange(uri, true);
    },
    rename(from, to) {
      return move(from, to);
    },
  };
  function update(remote?: Remote, lost?: Away) {
    const known = away?.home ?? connected?.home;
    if (lost && known === home) {
      // The text on the screen stays as it is, so there is nothing to tell
      // VS Code. Every read and save checks the connection itself.
      connected = undefined;
      away = lost;
      generation++;
      pending = undefined;
      clearTimeout(tick);
      showDestination();
      return;
    }

    const returned = remote !== connected && remote?.home === known;
    const changed = !returned && (!!away || connected !== remote);
    connected = remote;
    away = undefined;
    if (changed || returned) generation++;
    pending = undefined;
    for (const doc of workspace.textDocuments ?? [])
      if (owns(doc.uri)) restoreBase(relative(doc.uri), doc);
    // Keep unsaved buffers and their original content hashes across a reconnect.
    // The session and write grant are still checked again for every save.
    const dirty = new Set(
      (workspace.textDocuments ?? [])
        .filter((doc) => doc.isDirty && owns(doc.uri))
        .map((doc) => relative(doc.uri)),
    );
    const files = [...sizes.keys()]
      .filter((path) => !dirty.has(path))
      .map((path) => Uri.joinPath(root, path));
    if (changed) {
      sizes.clear();
      initialized = false;
      for (const path of grants.keys())
        if (!dirty.has(path)) grants.delete(path);
      listed.clear();
      showDestination();
      folderVersions.clear();
      notified.clear();
      markers.clear();
      pendingReload.clear();
      schedule();
      for (const [path, hash] of versions) {
        if (dirty.has(path)) notified.set(path, hash);
        else versions.delete(path);
      }
      if (!remote || remote.home !== home) {
        const tabs = window.tabGroups.all.flatMap((group) =>
          group.tabs.filter(
            ({ input, isDirty }) =>
              !isDirty &&
              (input instanceof TabInputText
                ? owns(input.uri)
                : input instanceof TabInputTextDiff &&
                  (owns(input.original) || owns(input.modified))),
          ),
        );
        if (tabs.length)
          void window.tabGroups.close(tabs, true).then(undefined, () => {});
      }
    }
    // Files can have changed while the home was away. Reading them again
    // updates clean editors in place, without closing them.
    if (returned) {
      showDestination();
      schedule(0);
    }
    notify([
      { type: FileChangeType.Changed, uri: root },
      ...files.map((uri) => ({
        type: changed ? FileChangeType.Deleted : FileChangeType.Changed,
        uri,
      })),
    ]);
  }
  context.subscriptions.push(
    events,
    workspace.registerFileSystemProvider(scheme, provider, {
      isCaseSensitive: true,
    }),
    workspace.onDidOpenTextDocument((doc) => {
      if (owns(doc.uri)) restoreBase(relative(doc.uri), doc);
    }),
    workspace.onDidSaveTextDocument(saved),
    workspace.onDidCloseTextDocument((doc) => {
      if (
        owns(doc.uri) &&
        !workspace.textDocuments?.some(
          (item) => item.uri.toString() === doc.uri.toString(),
        )
      ) {
        versions.delete(relative(doc.uri));
        pendingReload.delete(relative(doc.uri));
        written.delete(relative(doc.uri));
        forgetBase(relative(doc.uri));
      }
    }),
    new Disposable(() => {
      watches.clear();
      clearTimeout(tick);
    }),
    workspace.onDidChangeTextDocument(({ document }) => {
      if (!owns(document.uri)) return;
      const file = relative(document.uri);
      if (document.isDirty) {
        restoreBase(file, document);
        rememberBase(file);
        return;
      }
      forgetBase(file);
      const reload = pendingReload.get(file);
      if (!reload || reload.hash === versions.get(file) || saving.has(file))
        return;
      // A clean editor reloads after readFile returns. Adopt its new base
      // only once the editor actually shows what readFile returned.
      if (editorText(document.getText()) !== reload.text) return;
      versions.set(file, reload.hash);
      pendingReload.delete(file);
    }),
    window.onDidChangeWindowState((state) => {
      if (focused === state.focused) return;
      focused = state.focused;
      // Refocusing is not a reconnect. Reconcile only actual changes.
      schedule(0);
    }),
  );
  return update;
}
