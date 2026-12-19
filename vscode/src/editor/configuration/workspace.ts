import {
  FileType,
  Uri,
  workspace,
  type TextDocument,
  type WorkspaceFolder,
} from "vscode";
import {
  project,
  type Project,
  type ParsedFile,
  type Entry,
} from "./project.ts";

export function folderOf(uri: Uri) {
  if (
    !workspace.isTrusted ||
    uri.scheme === "spook" ||
    uri.query ||
    uri.fragment ||
    !/\.ya?ml$/i.test(uri.path)
  )
    return;
  const folder = workspace.getWorkspaceFolder(uri);
  if (
    folder &&
    folder.uri.scheme === uri.scheme &&
    folder.uri.authority === uri.authority
  )
    return folder;
}

function projectPath(folder: WorkspaceFolder, uri: Uri) {
  return uri.path.slice(folder.uri.path.replace(/\/$/, "").length + 1);
}

export function projectUri(folder: WorkspaceFolder, path: string) {
  return Uri.joinPath(folder.uri, ...path.split("/"));
}

async function load(
  folder: WorkspaceFolder,
  signal: AbortSignal,
  parsed: Map<string, ParsedFile>,
  listings: Map<string, Entry[]>,
) {
  return project(
    {
      async list(path) {
        signal.throwIfAborted();
        const previous = listings.get(path);
        if (previous) return previous;
        const items = await workspace.fs.readDirectory(
          path ? projectUri(folder, path) : folder.uri,
        );
        signal.throwIfAborted();
        const entries = items
          .filter(
            ([, type]) => type === FileType.Directory || type === FileType.File,
          )
          .map(([name, type]) => ({
            name,
            directory: type === FileType.Directory,
          }));
        if (listings.size < 256) listings.set(path, entries);
        return entries;
      },
      async read(path) {
        signal.throwIfAborted();
        const uri = projectUri(folder, path);
        const doc = workspace.textDocuments.find(
          (open) => open.uri.toString() === uri.toString(),
        );
        if (doc && !doc.isClosed) return doc.getText();
        const stat = await workspace.fs.stat(uri);
        if (stat.type !== FileType.File || stat.size > 1_000_000)
          throw new Error("Cannot inspect this YAML file.");
        signal.throwIfAborted();
        const bytes = await workspace.fs.readFile(uri);
        signal.throwIfAborted();
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      },
    },
    parsed,
  );
}

export function configurationProjects() {
  // Retain directory entries and include locations, never source YAML. Each new
  // scan owns a copy so a late read cannot repopulate an invalidated entry.
  const cache = new Map<
    string,
    {
      controller: AbortController;
      task: Promise<Project>;
      parsed: Map<string, ParsedFile>;
      listings: Map<string, Entry[]>;
    }
  >();
  function edit(folder: WorkspaceFolder, uri: Uri) {
    const previous = cache.get(folder.uri.toString());
    if (!previous) return;
    previous.controller.abort();
    previous.parsed.delete(projectPath(folder, uri));
  }
  function invalidate(folder?: WorkspaceFolder) {
    for (const [key, record] of cache) {
      if (folder && key !== folder.uri.toString()) continue;
      record.controller.abort();
      cache.delete(key);
    }
  }

  async function get(doc: TextDocument) {
    const folder = folderOf(doc.uri);
    if (!folder) return;
    const key = folder.uri.toString();
    let record = cache.get(key);
    if (!record || record.controller.signal.aborted) {
      const controller = new AbortController();
      const parsed = new Map(record?.parsed);
      const listings = new Map(record?.listings);
      record = {
        controller,
        task: load(folder, controller.signal, parsed, listings),
        listings,
        parsed,
      };
      cache.set(key, record);
    }
    const version = doc.version;
    const data = await record.task.catch(() => undefined);
    const current = () =>
      !record.controller.signal.aborted &&
      !doc.isClosed &&
      version === doc.version;
    const path = projectPath(folder, doc.uri);
    const links = data?.links.get(path);
    if (data && links && current())
      return { folder, path, data, links, current };
  }
  return { get, edit, invalidate, dispose: () => invalidate() };
}
