import type { Uri, WorkspaceFolder } from "vscode";

import type { ConfigurationDocument } from "./sections.ts";

export const configuration = "configuration.yaml";
export type Entry = { name: string; directory: boolean };
// Every question to a home crosses the network, so with a file it also gives the
// next ones that are wanted.
export type HomeFiles = {
  readerOf(
    wanted: Set<string>,
  ): (path: string) => Promise<{ text: string; version?: string }>;
  // Lists the folders of these files in one question, as far as there is room.
  lookAhead(paths: string[]): Promise<void>;
  // The version in its last listing.
  versionOf(path: string): string | undefined;
  // Whether a folder held more than it lists.
  readonly isCut: boolean;
  // The listing is old, for this file and maybe for others. Read all of it again.
  changed(): void;
};
export type ProjectFiles = {
  list(path: string): Promise<Entry[]>;
  read(path: string): Promise<string>;
  // The editor it is open in, which has its text parsed already.
  open?(path: string): ConfigurationDocument | undefined;
  // Not there for a folder on a disk.
  home?: HomeFiles;
};

// For a search through these files, in this order.
export function sourceReader({ home, read }: ProjectFiles, paths: string[]) {
  const ahead = home?.readerOf(new Set(paths));
  return ahead ? async (path: string) => (await ahead(path)).text : read;
}

export function allowed(name: string) {
  return (
    !!name &&
    !name.startsWith(".") &&
    !/^secrets\.ya?ml$/i.test(name) &&
    !/[\\/:\x00-\x1f]/.test(name)
  );
}

// Work with workspace-relative paths only. Never pass an include to a URL
// parser or let a provider interpret it as a different scheme or authority.
export function resolvePath(source: string, path: string) {
  if (path.startsWith("/")) return;
  const parts = source.split("/").slice(0, -1);
  for (const name of path.split("/")) {
    if (!name || name === ".") continue;
    if (name === "..") {
      if (!parts.length) return;
      parts.pop();
    } else if (allowed(name)) parts.push(name);
    else return;
  }
  return parts.join("/");
}

export function projectPath(folder: WorkspaceFolder, uri: Uri) {
  return uri.path.slice(folder.uri.path.replace(/\/$/, "").length + 1);
}

export function join(parent: string, name: string) {
  return parent ? parent + "/" + name : name;
}

// With !include_dir_named, what is in a file gets the name of that file.
export function nameOfFile(path: string) {
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.ya?ml$/i, "");
}

export function projectPaths(files: ProjectFiles) {
  const directories = new Map<string, Promise<Entry[]>>();
  // Without every folder, a path that is not found can still be there.
  let missesFolders = false;
  // One include leads to more files than Spook follows.
  let cut = false;
  function list(path: string) {
    let result = directories.get(path);
    if (!result) {
      if (directories.size >= 256) {
        missesFolders = true;
        return Promise.resolve([]);
      }
      result = files
        .list(path)
        .then((entries) => entries.filter((entry) => allowed(entry.name)));
      directories.set(path, result);
    }
    return result;
  }

  // Check every segment against the provider's listing. The host excludes
  // symbolic links and unknown file types before they can become candidates.
  async function entry(path: string) {
    let parent = "";
    let match: Entry | undefined;
    if (!path) return { name: "", directory: true };
    for (const segment of path.split("/")) {
      if (match && !match.directory) return;
      match = (await list(parent)).find((e) => e.name === segment);
      if (!match) return;
      parent = join(parent, segment);
    }
    return match;
  }

  async function expand(path: string, targets: string[]) {
    const entries = await list(path);
    // Home Assistant sorts files within each directory before descending.
    const files = entries
      .filter((entry) => !entry.directory && entry.name.endsWith(".yaml"))
      .map((entry) => entry.name)
      .sort();
    for (const name of files) {
      if (targets.length >= 512) {
        cut = true;
        return;
      }
      targets.push(join(path, name));
    }
    for (const child of entries) {
      // Another include has its own room.
      if (missesFolders || (cut && targets.length >= 512)) return;
      if (child.directory) await expand(join(path, child.name), targets);
    }
  }

  async function isBlueprint(path: string) {
    return !!blueprintDomain(path) && (await entry(path))?.directory === false;
  }

  async function blueprints(domain: string) {
    if (!domains.has(domain)) return [];
    const base = "blueprints/" + domain;
    const paths: string[] = [];
    if ((await entry(base))?.directory) await expand(base, paths);
    return paths.map((path) => path.slice(base.length + 1)).sort();
  }
  return {
    list,
    entry,
    expand,
    isBlueprint,
    blueprints,
    get missesFolders() {
      return missesFolders;
    },
    get limited() {
      return missesFolders || cut || !!files.home?.isCut;
    },
  };
}

export type Domain = "automation" | "script" | "template";
const domains = new Set<string>(["automation", "script", "template"]);

export function blueprintDomain(path: string): Domain | undefined {
  const [base, domain, ...rest] = path.split("/");
  if (
    base === "blueprints" &&
    domains.has(domain) &&
    rest.length &&
    rest.every(allowed) &&
    path.endsWith(".yaml")
  )
    return domain as Domain;
}
