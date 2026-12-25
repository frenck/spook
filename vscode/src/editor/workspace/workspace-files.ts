import {
  type FileChangeEvent,
  FileChangeType,
  FileSystemError,
  FileType,
  languages,
  Location,
  Position,
  SymbolInformation,
  SymbolKind,
  Uri,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { editorError } from "../../protocol/client.ts";
import type { DocumentRef } from "../drafts/draft.ts";
import {
  type HomeWorkspace,
  relativePath,
  unavailable,
} from "./home-workspace.ts";
import {
  filePath,
  workspaceFolders,
  WorkspaceIndex,
} from "./workspace-model.ts";

// An empty folder would suggest that this home has nothing to edit.
function listingProblem(folder: string, problem: string) {
  if (
    problem === "not_editable" &&
    (folder === "/automations" || folder === "/scenes")
  )
    return t(
      "Spook cannot edit the items in {0}. Check that it is a list and that every item has its own unique ID.",
      folder.slice(1) + ".yaml",
    );
  return editorError(problem).message;
}

export function workspaceFiles(
  folder: HomeWorkspace | undefined,
  startup: (() => Promise<unknown>) | undefined,
  fire: (changes: FileChangeEvent[]) => void,
) {
  let remote: Remote | undefined;
  let includeScenes = false;
  let index: Promise<WorkspaceIndex> | undefined;
  let previous: WorkspaceIndex | undefined;
  let expires = 0;
  let watching: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function invalidate() {
    if (!folder) return;
    index = undefined;
    clearTimeout(timer);
    if (!previous || remote?.home !== folder.home) return;
    timer = setTimeout(() => void catalog().catch(() => undefined), 250);
  }

  function notify(next: WorkspaceIndex) {
    if (!folder || next === previous) return;
    const before = previous;
    previous = next;
    if (!before) return;
    const { created, deleted } = next.changesSince(before);
    const change = (path: string, type: FileChangeType) => ({
      uri: Uri.joinPath(folder.root, path.slice(1)),
      type,
    });
    const events = [
      ...deleted.map((path) => change(path, FileChangeType.Deleted)),
      ...created.map((path) => change(path, FileChangeType.Created)),
    ];
    if (events.length) fire(events);
  }

  function update(next?: Remote) {
    if (!folder) return;
    if (next !== remote) {
      watching?.();
      watching = undefined;
      remote = next;
      if (next?.home === folder.home) {
        // The root can be listed before startup finishes. Tell Explorer when
        // negotiation adds the scene directory, even if it is still empty.
        // A transient disconnect must not signal deletion of open scene tabs.
        const supported =
          next.client.result.capabilities.includes("editor.files") &&
          next.client.result.capabilities.includes("scene.open");
        if (includeScenes !== supported) {
          includeScenes = supported;
          fire([
            {
              uri: Uri.joinPath(folder.root, "scenes"),
              type: supported ? FileChangeType.Created : FileChangeType.Deleted,
            },
          ]);
        }
        const subscriptions = [
          "entity_registry_updated",
          "lovelace_updated",
        ].map((event_type) =>
          next.client
            .subscribe("subscribe_events", { event_type }, invalidate)
            .catch(() => undefined),
        );
        watching = () => {
          for (const task of subscriptions) void task.then((stop) => stop?.());
        };
      }
    }
    invalidate();
  }

  async function catalog(): Promise<WorkspaceIndex> {
    await startup?.();
    const active = remote;
    if (
      !active ||
      active.home !== folder?.home ||
      !active.client.result.capabilities.includes("editor.files")
    )
      throw unavailable();
    if (!index || Date.now() > expires) {
      expires = Infinity;
      const scenes = includeScenes;
      const listing = Promise.resolve().then(() =>
        scenes
          ? active.client.request("spook/editor/files", {
              include_scenes: true,
            })
          : active.client.request("spook/editor/files"),
      );
      index = listing.then((raw) => new WorkspaceIndex(raw, scenes));
    }
    const request = index;
    try {
      const result = await request;
      if (remote !== active) throw unavailable();
      if (request !== index) return catalog();
      if (expires === Infinity) expires = Date.now() + 5000;
      if (previous && previous !== result) result.keepUnreadable(previous);
      notify(result);
      return result;
    } catch (error) {
      if (request === index) index = undefined;
      throw error;
    }
  }

  function path(uri: Uri) {
    return relativePath(folder, uri);
  }
  function directory(uri: Uri) {
    const value = path(uri);
    return (
      value === "/" ||
      workspaceFolders(includeScenes).some((name) => value === "/" + name)
    );
  }
  async function readDirectory(uri: Uri): Promise<[string, FileType][]> {
    const value = path(uri);
    if (value === "/")
      return workspaceFolders(includeScenes).map((name) => [
        name,
        FileType.Directory,
      ]);
    if (!value || !directory(uri)) throw FileSystemError.FileNotFound(uri);
    const files = await catalog();
    const entries = files.list(value);
    if (!entries) throw FileSystemError.FileNotFound(uri);
    const problem = files.problem(value);
    if (problem)
      throw FileSystemError.Unavailable(listingProblem(value, problem));
    return entries.map((name) => [name, FileType.File]);
  }
  async function entry(uri: Uri) {
    const value = path(uri);
    if (
      !value ||
      !/^\/(automations|scripts|dashboards|scenes)\/[a-z0-9._-]+\.yaml$/.test(
        value,
      )
    )
      throw FileSystemError.FileNotFound(uri);
    const item = (await catalog()).file(value);
    if (!item) throw FileSystemError.FileNotFound(uri);
    return item;
  }
  // The latest listing, without asking Home Assistant.
  function listed(uri: Uri) {
    const value = path(uri);
    return value ? previous?.file(value) : undefined;
  }
  function source(home: string, ref: DocumentRef) {
    if (folder?.home === home)
      return Uri.joinPath(folder.root, filePath(ref).slice(1));
  }
  // VS Code exposes workspace symbols to virtual filesystems through Go to Symbol
  // in Workspace and the # prefix in Quick Open.
  const symbols =
    folder &&
    languages.registerWorkspaceSymbolProvider({
      async provideWorkspaceSymbols(query, token) {
        const files = await catalog().catch(() => undefined);
        if (!files || token.isCancellationRequested) return [];
        const pattern = query.toLowerCase();
        return files
          .list("/")!
          .flatMap((name) =>
            (files.list("/" + name) ?? [])
              .filter((filename) => filename.includes(pattern))
              .map(
                (filename) =>
                  new SymbolInformation(
                    filename,
                    SymbolKind.File,
                    name,
                    new Location(
                      Uri.joinPath(folder.root, name, filename),
                      new Position(0, 0),
                    ),
                  ),
              ),
          );
      },
    });
  return {
    update,
    readDirectory,
    entry,
    listed,
    directory,
    path,
    source,
    dispose() {
      symbols?.dispose();
      clearTimeout(timer);
      watching?.();
    },
  };
}
