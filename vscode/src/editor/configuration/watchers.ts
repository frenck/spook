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

import { configurationScheme } from "../workspace/home-workspace.ts";
import { isConfigurationFolder } from "./link-offer.ts";
import { configuration } from "./paths.ts";
import type { ConfigurationProjects } from "./workspace.ts";

// The configuration folder of a home reports changes even after a tab closes.
// Only a buffer that may have supplied different YAML needs a fresh read on
// close. Remember edits through discard, which can clear isDirty first.
export function configurationBuffers(changed: (uri: Uri) => void) {
  const edited = new WeakSet(
    workspace.textDocuments.filter((doc) => doc.isDirty),
  );
  return {
    edit(doc: TextDocument) {
      if (doc.uri.scheme === configurationScheme) edited.add(doc);
      changed(doc.uri);
    },
    close(doc: TextDocument) {
      if (
        doc.uri.scheme !== configurationScheme ||
        doc.isDirty ||
        edited.has(doc)
      )
        changed(doc.uri);
      edited.delete(doc);
    },
  };
}

// Home Assistant skips hidden folders, and its own storage changes all the time.
// A name with a dot is mostly a file, unless an include looked there.
function mayBeFolder(
  folder: WorkspaceFolder,
  uri: Uri,
  included: ConfigurationProjects["included"],
) {
  const path = uri.path.slice(folder.uri.path.length);
  if (path.includes("/.") || /\.ya?ml$/i.test(path)) return false;
  const name = path.slice(path.lastIndexOf("/") + 1);
  return !name.includes(".") || included(folder, uri);
}

type WatchOptions = {
  pattern: string;
  // A file that is still there only needs to be read again itself.
  changed: (uri: Uri, sameFiles?: boolean) => void;
  created?: (folder: WorkspaceFolder) => void;
  foldersChanged: (folder: WorkspaceFolder) => void;
  isIncluded: ConfigurationProjects["included"];
};

function watchFolder(
  folder: WorkspaceFolder,
  { pattern, changed, created, foldersChanged, isIncluded }: WatchOptions,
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
      foldersChanged(folder);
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

export function configurationWatchers(options: WatchOptions) {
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
        uri.scheme === configurationScheme ||
        uri.query ||
        uri.fragment
      )
        continue;
      const key = uri.toString();
      current.add(key);
      if (!roots.has(key)) roots.set(key, watchFolder(folder, options));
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
  included: ConfigurationProjects["included"],
) {
  if (uri.path === folder.uri.path || /\.(?:ya?ml|jinja)$/i.test(uri.path))
    return true;
  return type !== FileChangeType.Changed && mayBeFolder(folder, uri, included);
}

// The configuration folder of a home says itself what changed, so nothing
// else has to watch it.
export function remoteConfigurationChanges(
  projects: Pick<ConfigurationProjects, "edit" | "included" | "invalidate">,
  changes: readonly FileChangeEvent[],
) {
  if (!workspace.isTrusted || !changes.length) return;
  const folder = workspace.getWorkspaceFolder(changes[0].uri);
  if (folder?.uri.scheme !== configurationScheme) return;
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
