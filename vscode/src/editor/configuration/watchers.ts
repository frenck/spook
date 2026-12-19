import {
  RelativePattern,
  Uri,
  workspace,
  type FileSystemWatcher,
  type WorkspaceFolder,
} from "vscode";
import { isConfigurationFolder } from "./link-offer.ts";
import { configuration } from "./paths.ts";

function watchFolder(
  folder: WorkspaceFolder,
  pattern: string,
  changed: (uri: Uri) => void,
  created?: (folder: WorkspaceFolder) => void,
) {
  const root = Uri.joinPath(folder.uri, configuration).toString();
  const marker = workspace.createFileSystemWatcher(
    new RelativePattern(folder, configuration),
  );
  let files: FileSystemWatcher | undefined;
  let generation = 0;

  function included(uri: Uri) {
    // The marker owns root events. A nested workspace folder owns its files.
    if (
      uri.toString() !== root &&
      workspace.getWorkspaceFolder(uri)?.uri.toString() ===
        folder.uri.toString()
    )
      changed(uri);
  }

  async function check() {
    const scan = ++generation;
    const valid = await isConfigurationFolder(folder);
    if (scan !== generation) return;
    if (!valid) {
      files?.dispose();
      files = undefined;
    } else if (!files) {
      files = workspace.createFileSystemWatcher(
        new RelativePattern(folder, pattern),
      );
      files.onDidCreate(included);
      files.onDidChange(included);
      files.onDidDelete(included);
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
    },
  };
}

export function configurationWatchers(
  pattern: string,
  changed: (uri: Uri) => void,
  created?: (folder: WorkspaceFolder) => void,
) {
  const roots = new Map<string, ReturnType<typeof watchFolder>>();

  function refresh() {
    const folders = workspace.isTrusted
      ? (workspace.workspaceFolders ?? [])
      : [];
    const current = new Set<string>();
    for (const folder of folders) {
      const { uri } = folder;
      if (uri.scheme === "spook" || uri.query || uri.fragment) continue;
      const key = uri.toString();
      current.add(key);
      if (!roots.has(key))
        roots.set(key, watchFolder(folder, pattern, changed, created));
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
