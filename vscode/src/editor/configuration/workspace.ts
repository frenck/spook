import {
  FileSystemError,
  FileType,
  type TextDocument,
  Uri,
  workspace,
  type WorkspaceFolder,
} from "vscode";

import { t } from "../../i18n.ts";
import { aboutThisFile } from "../configuration-folder/protocol.ts";
import { openDocument } from "../open-document.ts";
import { configurationScheme } from "../workspace/home-workspace.ts";
import { configuration, type Entry, projectPath } from "./paths.ts";
import {
  type Link,
  type ParsedFile,
  type Project,
  project,
} from "./project.ts";
import { type SecretCatalog, secretCatalog } from "./secrets.ts";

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
      (uri.scheme === configurationScheme &&
        folder.uri.authority.toLowerCase() === uri.authority.toLowerCase()))
  )
    return folder;
}

export function projectUri(folder: WorkspaceFolder, path: string) {
  return Uri.joinPath(folder.uri, ...path.split("/"));
}

// VS Code can make new objects for folders that did not change.
export function sameFolders(
  one: readonly WorkspaceFolder[],
  other: readonly WorkspaceFolder[],
) {
  return (
    one.length === other.length &&
    one.every(
      ({ uri }, index) => uri.toString() === other[index].uri.toString(),
    )
  );
}

// What is linked to a home. A draft can be called configuration.yaml too, so a
// folder of drafts never counts.
export function linkedFolders(linked: (folder: WorkspaceFolder) => boolean) {
  return (workspace.workspaceFolders ?? []).filter(
    (folder) => folder.uri.scheme !== "spook" && linked(folder),
  );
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
) {
  check(folder, uri, signal);
  const stat = await workspace.fs.stat(uri);
  if (stat.type !== FileType.File || stat.size > 1_000_000)
    throw new Error(t("Cannot inspect this YAML file."));
  check(folder, uri, signal);
  const open = openYaml(uri);
  if (open !== undefined) return open;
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

export type HomeFile = { marker: string; bytes: Uint8Array };

// The configuration folder of a home, for a scan that wants all of it.
export type HomeFolder = {
  // It is cut when there is more in the folder than the home lists.
  list(uri: Uri): Promise<{ entries: [string, FileType][]; cut: boolean }>;
  lookAhead(uris: Uri[], signal: AbortSignal): Promise<void>;
  // What it said about a file, the last time it listed the folder.
  known(
    uri: Uri,
  ): { marker?: string; size: number; closed?: string } | undefined;
  // One answer: the first of these files, and the next ones that fit. An error
  // in it is about that file.
  read(
    uris: Uri[],
    limit: number,
    signal: AbortSignal,
  ): Promise<(HomeFile | Error)[]>;
};

function filesOfHome(
  home: HomeFolder,
  folder: WorkspaceFolder,
  signal: AbortSignal,
  onLost: (error: unknown) => void,
  onChanged: () => void,
) {
  const uriOf = (path: string) => projectUri(folder, path);
  async function ask<T>(question: () => Promise<T>) {
    signal.throwIfAborted();
    try {
      return await question();
    } catch (error) {
      if (!aboutThisFile(error)) onLost(error);
      throw error;
    }
  }

  // The text of a file in an editor can differ from what the home has.
  const versionOf = (uri: Uri, marker = home.known(uri)?.marker) =>
    marker && `${marker}/${openDocument(uri)?.version ?? ""}`;
  const tooLarge = (uri: Uri) => (home.known(uri)?.size ?? 0) > 1_000_000;
  const comesFromHome = (uri: Uri) =>
    owns(folder, uri) && !openDocument(uri) && !tooLarge(uri);

  function readerOf(wanted: Set<string>) {
    const found = new Map<string, HomeFile | Error>();
    let asking: Promise<void> | undefined;
    // This file, and what more fits in the same answer.
    async function readFrom(path: string) {
      const more = [...wanted].filter(
        (other) =>
          other !== path && !found.has(other) && comesFromHome(uriOf(other)),
      );
      const next = [path, ...more];
      const answer = await ask(() =>
        home.read(next.map(uriOf), 1_000_000, signal),
      );
      for (const [index, file] of answer.entries())
        found.set(next[index], file);
      asking = undefined;
    }

    return async (path: string) => {
      const uri = uriOf(path);
      check(folder, uri, signal);
      if (tooLarge(uri)) throw new Error(t("Cannot inspect this YAML file."));
      const known = home.known(uri);
      // What the home closed or lost does not come from an editor either.
      const open = known && !known.closed ? openYaml(uri) : undefined;
      if (open !== undefined) return { text: open, version: versionOf(uri) };

      while (!found.has(path)) await (asking ??= readFrom(path));
      const file = found.get(path)!;
      check(folder, uri, signal);
      if (file instanceof Error) throw file;
      const text =
        openYaml(uri) ??
        new TextDecoder("utf-8", { fatal: true }).decode(file.bytes);
      return { text, version: versionOf(uri, file.marker) };
    };
  }

  const files = {
    isCut: false,
    async list(uri: Uri) {
      const { entries, cut } = await ask(() => home.list(uri));
      files.isCut ||= cut;
      return entries;
    },
    async lookAhead(paths: string[]) {
      if (paths.length)
        await ask(() => home.lookAhead(paths.map(uriOf), signal));
    },
    readerOf,
    versionOf: (path: string) => versionOf(uriOf(path)),
    changed: onChanged,
  };
  return files;
}

function load(
  folder: WorkspaceFolder,
  signal: AbortSignal,
  parsed: Map<string, ParsedFile>,
  listings: Map<string, Entry[]>,
  home?: ReturnType<typeof filesOfHome>,
) {
  return project(
    {
      async list(path) {
        const directory = path ? projectUri(folder, path) : folder.uri;
        const owner = path ? directory : projectUri(folder, configuration);
        check(folder, owner, signal);
        const previous = listings.get(path);
        if (previous) return previous;
        const items = home
          ? await home.list(directory)
          : await workspace.fs.readDirectory(directory);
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
      read: home
        ? async (path) => (await home.readerOf(new Set())(path)).text
        : (path) => readYaml(folder, projectUri(folder, path), signal),
      home,
      open: (path) => openDocument(projectUri(folder, path)),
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

export type ConfigurationProjects = ReturnType<typeof configurationProjects>;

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
  let homes: HomeFolder | undefined;

  // Without a file, more than the text of one file changed in a home. The next
  // scan compares every file with the listing.
  function edit(folder: WorkspaceFolder, uri?: Uri) {
    const previous = cache.get(folder.uri.toString());
    if (!previous) return;
    // A pending scan may still index text it read before the abort. Detach
    // its map once, before dropping entries for edits, reverts and closes.
    if (!previous.controller.signal.aborted) {
      previous.controller.abort();
      previous.parsed = new Map(previous.parsed);
    }
    if (uri) previous.parsed.delete(projectPath(folder, uri));
    if (!uri || /\/secrets\.yaml$/i.test(uri.path)) {
      previous.secrets.dispose();
      previous.secrets = secretLookup(folder);
    }
  }
  // Whether an include looked in this folder, or in the one it is in. The
  // folder of the configuration itself is always looked in.
  function included(folder: WorkspaceFolder, uri: Uri) {
    const listings = cache.get(folder.uri.toString())?.listings;
    const path = projectPath(folder, uri);
    const parent = path.slice(0, Math.max(0, path.lastIndexOf("/")));
    return !!listings?.has(path) || (!!parent && !!listings?.has(parent));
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
    const remote = folder.uri.scheme === configurationScheme;
    const home = remote ? homes : undefined;
    if (remote && !home) return;
    let record = cache.get(key);
    if (record && !record.sameRoots()) {
      invalidate(folder);
      record = undefined;
    }
    if (!record || record.controller.signal.aborted) {
      const controller = new AbortController();
      const parsed = record?.parsed ?? new Map<string, ParsedFile>();
      // The folder of a home keeps its own, and hears what changes in them.
      const listings = new Map(home ? undefined : record?.listings);
      const roots = [...(workspace.workspaceFolders ?? [])];
      record = {
        controller,
        sameRoots: () => sameFolders(roots, workspace.workspaceFolders ?? []),
        // Without an answer of the home nothing is certain, so all of it fails.
        task: new Promise((resolve, reject) => {
          const { signal } = controller;
          const files =
            home &&
            filesOfHome(home, folder, signal, reject, () => invalidate(folder));
          load(folder, signal, parsed, listings, files).then(resolve, reject);
        }),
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
    // A file the project cannot place gets no help from Spook.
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
  return {
    get,
    forFolder,
    edit,
    included,
    invalidate,
    // Without this, there is no project of a home.
    readHomesWith(folder: HomeFolder) {
      homes = folder;
    },
    dispose: () => invalidate(),
  };
}
