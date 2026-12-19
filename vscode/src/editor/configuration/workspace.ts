import {
  FileType,
  FileSystemError,
  Uri,
  workspace,
  type TextDocument,
  type WorkspaceFolder,
} from "vscode";
import { secretCatalog, type SecretCatalog } from "./secrets.ts";
import {
  project,
  type Project,
  type ParsedFile,
  type Link,
} from "./project.ts";

import type { Entry } from "./paths.ts";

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

async function readYaml(uri: Uri, signal: AbortSignal) {
  signal.throwIfAborted();
  const stat = await workspace.fs.stat(uri);
  if (stat.type !== FileType.File || stat.size > 1_000_000)
    throw new Error("Cannot inspect this YAML file.");
  signal.throwIfAborted();
  const doc = workspace.textDocuments.find(
    (open) => open.uri.toString() === uri.toString(),
  );
  if (doc && !doc.isClosed) {
    const text = doc.getText();
    if (text.length > 1_000_000) throw new Error("YAML buffer too large.");
    return text;
  }
  const bytes = await workspace.fs.readFile(uri);
  signal.throwIfAborted();
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

// Editing a reference should not reread every secrets file on a remote host.
// Invalidate this index separately when a secrets buffer or the filesystem changes.
function secretLookup(folder: WorkspaceFolder) {
  const controller = new AbortController();
  const catalogs = new Map<string, Promise<SecretCatalog>>();
  function get(source: string) {
    const directory = source.slice(0, source.lastIndexOf("/") + 1);
    let task = catalogs.get(directory);
    if (!task) {
      task = secretCatalog(source, async (path) => {
        try {
          return await readYaml(projectUri(folder, path), controller.signal);
        } catch (error) {
          if (error instanceof FileSystemError && error.code === "FileNotFound")
            return;
          throw error;
        }
      });
      catalogs.set(directory, task);
    }
    return task;
  }
  return { get, dispose: () => controller.abort() };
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
      read: (path) => readYaml(projectUri(folder, path), signal),
    },
    parsed,
  );
}

export type ConfigurationSource = {
  folder: WorkspaceFolder;
  path: string;
  data: Project;
  links: Link[];
  current: () => boolean;
  secretRefs: ReturnType<Project["secretRefs"]>;
  secrets: () => Promise<SecretCatalog>;
};

export function configurationProjects() {
  // Retain file metadata and navigation indexes, never source YAML. Each new
  // scan owns a copy so a late read cannot repopulate an invalidated entry.
  const cache = new Map<
    string,
    {
      controller: AbortController;
      task: Promise<Project>;
      secrets: ReturnType<typeof secretLookup>;
      parsed: Map<string, ParsedFile>;
      listings: Map<string, Entry[]>;
    }
  >();
  function edit(folder: WorkspaceFolder, uri: Uri) {
    const previous = cache.get(folder.uri.toString());
    if (!previous) return;
    previous.controller.abort();
    previous.parsed.delete(projectPath(folder, uri));
    if (/\/secrets\.yaml$/i.test(uri.path)) {
      previous.secrets.dispose();
      previous.secrets = secretLookup(folder);
    }
  }
  function invalidate(folder?: WorkspaceFolder) {
    for (const [key, record] of cache) {
      if (folder && key !== folder.uri.toString()) continue;
      record.controller.abort();
      record.secrets.dispose();
      cache.delete(key);
    }
  }

  async function forFolder(folder: WorkspaceFolder) {
    if (
      !workspace.isTrusted ||
      folder.uri.scheme === "spook" ||
      folder.uri.query ||
      folder.uri.fragment
    )
      return;
    const key = folder.uri.toString();
    let record = cache.get(key);
    if (!record || record.controller.signal.aborted) {
      const controller = new AbortController();
      const parsed = new Map(record?.parsed);
      const listings = new Map(record?.listings);
      record = {
        controller,
        task: load(folder, controller.signal, parsed, listings),
        secrets: record?.secrets ?? secretLookup(folder),
        listings,
        parsed,
      };
      cache.set(key, record);
    }
    const data = await record.task.catch(() => undefined);
    const current = () =>
      workspace.isTrusted && !record.controller.signal.aborted;
    if (data && current()) return { data, current, secrets: record.secrets };
  }

  async function get(
    doc: TextDocument,
  ): Promise<ConfigurationSource | undefined> {
    // A broad directory include can also cover files owned by ESPHome.
    if (doc.languageId === "esphome") return;
    const folder = folderOf(doc.uri);
    if (!folder) return;
    const version = doc.version;
    const project = await forFolder(folder);
    if (!project) return;
    const { data } = project;
    const current = () =>
      project.current() && !doc.isClosed && version === doc.version;
    const path = projectPath(folder, doc.uri);
    const links =
      data.links.get(path) ??
      ((await data.isBlueprint(path).catch(() => false)) ||
      (await data.standalone(path).catch(() => false))
        ? []
        : undefined);
    if (links && current())
      return {
        folder,
        path,
        data,
        links,
        current,
        secretRefs: data.secretRefs(path),
        secrets: () => project.secrets.get(path),
      };
  }
  return { get, forFolder, edit, invalidate, dispose: () => invalidate() };
}
