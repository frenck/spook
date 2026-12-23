import { t } from "../../i18n.ts";
import {
  FileType,
  FileSystemError,
  Uri,
  workspace,
  type FileStat,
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
    (folder.uri.authority === uri.authority ||
      (uri.scheme === "spook-config" &&
        folder.uri.authority.toLowerCase() === uri.authority.toLowerCase()))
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
  if (!owns(folder, uri))
    throw new Error(t("Outside this configuration folder."));
}

function openDocument(uri: Uri) {
  return workspace.textDocuments.find(
    (open) => !open.isClosed && open.uri.toString() === uri.toString(),
  );
}

function openYaml(uri: Uri) {
  const doc = openDocument(uri);
  if (!doc) return;
  const text = doc.getText();
  if (text.length > 1_000_000) throw new Error(t("YAML buffer too large."));
  return text;
}

async function readYaml(
  folder: WorkspaceFolder,
  uri: Uri,
  signal: AbortSignal,
  grant?: Promise<FileStat | undefined>,
) {
  check(folder, uri, signal);
  // The mounted provider checks the grant, path and 512 KiB limit on
  // every read. A separate stat would fetch the whole grant list per include.
  // An open buffer bypasses that read, so still check its current grant.
  if (uri.scheme !== "spook-config" || openDocument(uri)) {
    const stat = await (grant ?? workspace.fs.stat(uri));
    if (stat?.type !== FileType.File || stat.size > 1_000_000)
      throw new Error(t("Cannot inspect this YAML file."));
    check(folder, uri, signal);
    const open = openYaml(uri);
    if (open !== undefined) return open;
  }
  const bytes = await workspace.fs.readFile(uri);
  check(folder, uri, signal);
  if (bytes.byteLength > 1_000_000)
    throw new Error(t("Cannot inspect this YAML file."));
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
  // Only mounted workspaces have bounded grants (128 files) and coalesce
  // concurrent stat calls into one listing. Keep at most four reads pending
  // across all nesting levels, and never cache buffer contents.
  const grants = new Map<string, Promise<FileStat | undefined>>();
  const reads = new Map<string, Promise<string | undefined>>();
  async function stat(uri: Uri) {
    try {
      return await workspace.fs.stat(uri);
    } catch {
      return;
    }
  }
  function prefetch(siblings: string[], start: number) {
    if (reads.has(siblings[start]) || grants.has(siblings[start])) return;
    const open = !!openDocument(projectUri(folder, siblings[start]));
    for (let i = start; i < siblings.length; i++) {
      const path = siblings[i];
      if (parsed.has(path) || reads.has(path) || grants.has(path)) continue;
      const uri = projectUri(folder, path);
      if (signal.aborted || !owns(folder, uri)) break;
      if (!!openDocument(uri) !== open) break;
      if (open) {
        grants.set(path, stat(uri));
      } else {
        if (reads.size >= 4) break;
        reads.set(
          path,
          readYaml(folder, uri, signal).catch(() => undefined),
        );
      }
    }
  }
  async function read(path: string) {
    const uri = projectUri(folder, path);
    const grant = grants.get(path);
    grants.delete(path);
    const request = reads.get(path);
    if (!request) return readYaml(folder, uri, signal, grant);
    reads.delete(path);
    const text = await request;
    check(folder, uri, signal);
    if (text === undefined)
      throw new Error(t("Cannot inspect this YAML file."));
    return openYaml(uri) ?? text;
  }
  try {
    return await project(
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
        prefetch: folder.uri.scheme === "spook-config" ? prefetch : undefined,
        read,
      },
      parsed,
    );
  } finally {
    grants.clear();
    reads.clear();
  }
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
    return (await scan(folder))?.project;
  }

  async function scan(folder: WorkspaceFolder) {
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
    const data = await record.task.catch(() => undefined);
    const overtaken = record.controller.signal.aborted;
    // Retry a failure on the next request without evicting a newer scan or edit.
    if (!data && !overtaken && cache.get(key) === record) invalidate(folder);
    const current = () =>
      !record.controller.signal.aborted &&
      record.sameRoots() &&
      owns(folder, marker);
    return {
      project:
        data && current()
          ? { data, current, secrets: record.secrets }
          : undefined,
      overtaken,
    };
  }

  async function get(
    doc: TextDocument,
  ): Promise<ConfigurationSource | undefined> {
    // A broad directory include can also cover files owned by ESPHome.
    if (doc.languageId === "esphome") return;
    const folder = folderOf(doc.uri);
    if (!folder) return;
    const version = doc.version;
    let result = await scan(folder);
    // Another file can change during the scan, while this document is the same.
    // Without a new scan, a list of suggestions would open without ours.
    for (
      let retry = 0;
      retry < 2 && result?.overtaken && version === doc.version;
      retry++
    )
      result = await scan(folder);
    const project = result?.project;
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
