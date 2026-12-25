import {
  type FileChangeEvent,
  FileChangeType,
  type FileSystemWatcher,
  RelativePattern,
  type TextDocument,
  Uri,
  workspace,
  type WorkspaceFolder,
} from "vscode";

import { isConfigurationFolder } from "./link-offer.ts";
import { configuration } from "./paths.ts";
import type { configurationProjects } from "./workspace.ts";

// The configuration folder of a home reports changes even after a tab closes.
// Only a buffer that may have supplied different YAML needs a fresh read on
// close. Remember edits through discard, which can clear isDirty first.
export function configurationBuffers(changed: (uri: Uri) => void) {
  const edited = new WeakSet(
    workspace.textDocuments.filter((doc) => doc.isDirty),
  );
  return {
    edit(doc: TextDocument) {
      if (doc.uri.scheme === "spook-config") edited.add(doc);
      changed(doc.uri);
    },
    close(doc: TextDocument) {
      if (doc.uri.scheme !== "spook-config" || doc.isDirty || edited.has(doc))
        changed(doc.uri);
      edited.delete(doc);
    },
  };
}

type Projects = ReturnType<typeof configurationProjects>;

// Home Assistant skips hidden folders, and its own storage changes all the time.
// A name with a dot is mostly a file, unless an include looked there.
function mayBeFolder(
  folder: WorkspaceFolder,
  uri: Uri,
  included?: Projects["included"],
) {
  const path = uri.path.slice(folder.uri.path.length);
  if (path.includes("/.") || /\.ya?ml$/i.test(path)) return false;
  return !path.split("/").at(-1)!.includes(".") || !!included?.(folder, uri);
}

// A file that is still there only needs to be read again itself.
type Changed = (uri: Uri, sameFiles?: boolean) => void;

function watchFolder(
  folder: WorkspaceFolder,
  pattern: string,
  changed: Changed,
  created?: (folder: WorkspaceFolder) => void,
  foldersChanged?: (folder: WorkspaceFolder) => void,
  isIncluded?: Projects["included"],
) {
  const root = Uri.joinPath(folder.uri, configuration).toString();
  const marker = workspace.createFileSystemWatcher(
    new RelativePattern(folder, configuration),
  );
  let files: FileSystemWatcher | undefined;
  let folders: FileSystemWatcher | undefined;
  let generation = 0;

  // A nested workspace folder owns its files.
  function owned(uri: Uri) {
    return (
      workspace.getWorkspaceFolder(uri)?.uri.toString() ===
      folder.uri.toString()
    );
  }

  function included(uri: Uri, sameFiles = false) {
    // The marker owns root events.
    if (uri.toString() !== root && owned(uri)) changed(uri, sameFiles);
  }

  function moved(uri: Uri) {
    if (owned(uri) && mayBeFolder(folder, uri, isIncluded))
      foldersChanged?.(folder);
  }

  async function check() {
    const scan = ++generation;
    const valid = await isConfigurationFolder(folder);
    if (scan !== generation) return;
    if (!valid) {
      files?.dispose();
      files = undefined;
      folders?.dispose();
      folders = undefined;
    } else if (!files) {
      files = workspace.createFileSystemWatcher(
        new RelativePattern(folder, pattern),
      );
      files.onDidCreate((uri) => included(uri));
      files.onDidChange((uri) => included(uri, true));
      files.onDidDelete((uri) => included(uri));

      // Moving or deleting a folder says nothing about the YAML files in it.
      folders = workspace.createFileSystemWatcher(
        new RelativePattern(folder, "**"),
        false,
        true,
      );
      folders.onDidCreate(moved);
      folders.onDidDelete(moved);
    }
  }

  function update(uri: Uri) {
    void check();
    changed(uri);
  }
  marker.onDidCreate((uri) => {
    update(uri);
    created?.(folder);
  });
  marker.onDidChange(update);
  marker.onDidDelete(update);
  void check();

  return {
    dispose() {
      generation++;
      marker.dispose();
      files?.dispose();
      folders?.dispose();
    },
  };
}

export function configurationWatchers(
  pattern: string,
  changed: Changed,
  created?: (folder: WorkspaceFolder) => void,
  foldersChanged?: (folder: WorkspaceFolder) => void,
  isIncluded?: Projects["included"],
) {
  const roots = new Map<string, ReturnType<typeof watchFolder>>();

  function refresh() {
    const folders = workspace.isTrusted
      ? (workspace.workspaceFolders ?? [])
      : [];
    const current = new Set<string>();
    for (const folder of folders) {
      const { uri } = folder;
      // The configuration folder of a home tells about changes itself.
      if (
        uri.scheme === "spook" ||
        uri.scheme === "spook-config" ||
        uri.query ||
        uri.fragment
      )
        continue;
      const key = uri.toString();
      current.add(key);
      if (!roots.has(key))
        roots.set(
          key,
          watchFolder(
            folder,
            pattern,
            changed,
            created,
            foldersChanged,
            isIncluded,
          ),
        );
    }
    for (const [key, watcher] of roots) {
      if (current.has(key)) continue;
      watcher.dispose();
      roots.delete(key);
    }
  }

  refresh();
  return {
    refresh,
    dispose() {
      for (const watcher of roots.values()) watcher.dispose();
      roots.clear();
    },
  };
}

// What can be read by an include. A log that grows and a database that is
// written say nothing about the configuration.
function mayMatter(
  folder: WorkspaceFolder,
  { uri, type }: FileChangeEvent,
  included: Projects["included"],
) {
  if (uri.path === folder.uri.path || /\.(?:ya?ml|jinja)$/i.test(uri.path))
    return true;
  return type !== FileChangeType.Changed && mayBeFolder(folder, uri, included);
}

// The configuration folder of a home says itself what changed, so nothing
// else has to watch it.
export function remoteConfigurationChanges(
  projects: Pick<Projects, "edit" | "included" | "invalidate">,
  changes: readonly FileChangeEvent[],
) {
  if (!workspace.isTrusted || !changes.length) return;
  const folder = workspace.getWorkspaceFolder(changes[0].uri);
  if (folder?.uri.scheme !== "spook-config") return;
  const found = changes.filter((change) =>
    mayMatter(folder, change, projects.included),
  );
  if (!found.length) return;
  for (const { uri, type } of found) {
    // A file or folder that comes or goes can change what an include reads.
    if (type !== FileChangeType.Changed || !/\.ya?ml$/i.test(uri.path)) {
      projects.invalidate(folder);
      return folder;
    }
    projects.edit(folder, uri);
  }
  return folder;
}
