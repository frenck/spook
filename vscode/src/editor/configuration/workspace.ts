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

import { configuration, type Entry } from "./paths.ts";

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

// VS Code gives the deepest workspace folder ownership, even if the
// parent includes that folder and links to a different home.
function owns(folder: WorkspaceFolder, uri: Uri) {
  return (
    workspace.isTrusted &&
    workspace.getWorkspaceFolder(uri)?.uri.toString() === folder.uri.toString()
  );
}

function check(folder: WorkspaceFolder, uri: Uri, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!owns(folder, uri)) throw new Error("Outside this configuration folder.");
}

function openYaml(uri: Uri) {
  const doc = workspace.textDocuments.find(
    (open) => !open.isClosed && open.uri.toString() === uri.toString(),
  );
  if (!doc) return;
  const text = doc.getText();
  if (text.length > 1_000_000) throw new Error("YAML buffer too large.");
  return text;
}

async function readYaml(
  folder: WorkspaceFolder,
  uri: Uri,
  signal: AbortSignal,
) {
  check(folder, uri, signal);
  const stat = await workspace.fs.stat(uri);
  if (stat.type !== FileType.File || stat.size > 1_000_000)
    throw new Error("Cannot inspect this YAML file.");
  check(folder, uri, signal);
  const open = openYaml(uri);
  if (open !== undefined) return open;
  const bytes = await workspace.fs.readFile(uri);
  check(folder, uri, signal);
  // Opening a clean document during remote I/O does not invalidate the project.
  return (
    openYaml(uri) ?? new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  );
}

// Editing a reference should not reread every secrets file on a remote host.
// Invalidate this index separately when a secrets buffer or the filesystem changes.
function secretLookup(folder: WorkspaceFolder) {
  const controller = new AbortController();
  const catalogs = new Map<string, Promise<SecretCatalog>>();
  async function get(source: string): Promise<SecretCatalog> {
    const uri = projectUri(folder, source);
    const valid = () => !controller.signal.aborted && owns(folder, uri);
    if (!valid()) return { keys: new Map(), incomplete: true };
    const directory = source.slice(0, source.lastIndexOf("/") + 1);
    let task = catalogs.get(directory);
    if (!task) {
      task = secretCatalog(source, async (path) => {
        try {
          return await readYaml(
            folder,
            projectUri(folder, path),
            controller.signal,
          );
        } catch (error) {
          if (error instanceof FileSystemError && error.code === "FileNotFound")
            return;
          throw error;
        }
      });
      catalogs.set(directory, task);
    }
    const catalog = await task;
    return valid() ? catalog : { keys: new Map(), incomplete: true };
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
        const directory = path ? projectUri(folder, path) : folder.uri;
        const owner = path ? directory : projectUri(folder, configuration);
        check(folder, owner, signal);
        const previous = listings.get(path);
        if (previous) return previous;
        const items = await workspace.fs.readDirectory(directory);
        check(folder, owner, signal);
        const entries = items
          .filter(
            ([name, type]) =>
              (type === FileType.Directory || type === FileType.File) &&
              owns(folder, Uri.joinPath(directory, name)),
          )
          .map(([name, type]) => ({
            name,
            directory: type === FileType.Directory,
          }));
        if (listings.size < 256) listings.set(path, entries);
        return entries;
      },
      read: (path) => readYaml(folder, projectUri(folder, path), signal),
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
      sameRoots: () => boolean;
      task: Promise<Project>;
      secrets: ReturnType<typeof secretLookup>;
      parsed: Map<string, ParsedFile>;
      listings: Map<string, Entry[]>;
    }
  >();
  function edit(folder: WorkspaceFolder, uri: Uri) {
    const previous = cache.get(folder.uri.toString());
    if (!previous) return;
    // A pending scan may still index text it read before the abort. Detach
    // its map once, before dropping entries for edits, reverts and closes.
    if (!previous.controller.signal.aborted) {
      previous.controller.abort();
      previous.parsed = new Map(previous.parsed);
    }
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
    const marker = projectUri(folder, configuration);
    if (!owns(folder, marker)) return;
    let record = cache.get(key);
    if (record && !record.sameRoots()) {
      invalidate(folder);
      record = undefined;
    }
    if (!record || record.controller.signal.aborted) {
      const controller = new AbortController();
      const parsed = record?.parsed ?? new Map<string, ParsedFile>();
      const listings = new Map(record?.listings);
      const roots = (workspace.workspaceFolders ?? []).map((root) =>
        root.uri.toString(),
      );
      record = {
        controller,
        sameRoots() {
          const now = workspace.workspaceFolders ?? [];
          return (
            roots.length === now.length &&
            now.every((root, index) => root.uri.toString() === roots[index])
          );
        },
        task: load(folder, controller.signal, parsed, listings),
        secrets: record?.secrets ?? secretLookup(folder),
        listings,
        parsed,
      };
      cache.set(key, record);
    }
    const data = await record.task.catch(() => {
      // Retry on the next request without evicting a newer scan or edit.
      if (cache.get(key) === record && !record.controller.signal.aborted)
        invalidate(folder);
    });
    const current = () =>
      !record.controller.signal.aborted &&
      record.sameRoots() &&
      owns(folder, marker);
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
      project.current() &&
      owns(folder, doc.uri) &&
      !doc.isClosed &&
      version === doc.version;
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
