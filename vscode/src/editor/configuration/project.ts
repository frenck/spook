import { readTags, type Include } from "./tags.ts";

export type Entry = { name: string; directory: boolean };
export type ProjectFiles = {
  list(path: string): Promise<Entry[]>;
  read(path: string): Promise<string>;
};
export type Link = Include & { targets: string[]; problem?: string };
export const configuration = "configuration.yaml";

function allowed(name: string) {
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

function join(parent: string, name: string) {
  return parent ? parent + "/" + name : name;
}

export type ParsedFile = { length: number } & ReturnType<typeof readTags>;

export function project(
  files: ProjectFiles,
  parsed = new Map<string, ParsedFile>(),
) {
  const directories = new Map<string, Promise<Entry[]>>();
  const links = new Map<string, Link[]>();
  let characters = 0;
  let edges = 0;
  let limited = false;

  function list(path: string) {
    let result = directories.get(path);
    if (!result) {
      if (directories.size >= 256) {
        limited = true;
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
    for (const child of entries) {
      if (targets.length >= 512) {
        limited = true;
        return;
      }
      if (!child.directory && child.name.endsWith(".yaml"))
        targets.push(join(path, child.name));
    }
    for (const child of entries) {
      if (limited) return;
      if (child.directory) await expand(join(path, child.name), targets);
    }
  }

  async function resolve(source: string, link: Link) {
    const path = resolvePath(source, link.path);
    if (path === undefined) {
      link.problem = "Spook skips hidden, private and external paths.";
      return;
    }
    const target = await entry(path);
    if (limited) return;
    if (!target) {
      link.problem = "Include target not found or unavailable.";
    } else if (
      target.directory !== link.directory ||
      (!target.directory && link.path.endsWith("/"))
    ) {
      link.problem = link.directory
        ? "Expected a directory."
        : "Expected a YAML file.";
    } else if (link.directory) {
      await expand(path, link.targets);
    } else if (/\.ya?ml$/i.test(path)) {
      link.targets.push(path);
    } else link.problem = "Spook only follows YAML files.";
  }

  const active = new Set<string>();
  async function scan(path: string) {
    if (links.has(path) || limited) return;
    if (links.size >= 512) {
      limited = true;
      return;
    }
    let file = parsed.get(path);
    if (!file) {
      const text = await files.read(path);
      if (text.length > 1_000_000 || characters + text.length > 4_000_000) {
        limited = true;
        return;
      }
      file = {
        length: text.length,
        ...(text.includes("!include") || text.includes("!secret")
          ? readTags(text)
          : { includes: [], secrets: [] }),
      };
      parsed.set(path, file);
    }
    characters += file.length;
    if (characters > 4_000_000) {
      limited = true;
      return;
    }
    const refs: Link[] = file.includes.map((ref) => ({ ...ref, targets: [] }));
    links.set(path, refs);
    active.add(path);
    for (const link of refs) {
      if (limited) break;
      try {
        await resolve(path, link);
        edges += Math.max(1, link.targets.length);
        if (edges > 4096) {
          limited = true;
          break;
        }
        for (const target of link.targets) {
          if (active.has(target)) {
            link.problem = "Circular include through " + target + ".";
          } else {
            // A broken sibling must not hide valid files in a directory include.
            try {
              await scan(target);
            } catch {
              link.problem = "Could not read " + target + ".";
            }
          }
          if (limited) break;
        }
      } catch {
        link.problem = "Could not read the included YAML.";
      }
    }
    active.delete(path);
  }

  async function suggestions(source: string, ref: Include) {
    if (!links.has(source)) return [];
    const prefix = ref.path.slice(0, ref.path.lastIndexOf("/") + 1);
    const dir = resolvePath(source, prefix);
    if (dir === undefined || !(await entry(dir))?.directory) return [];
    return (await list(dir))
      .filter(
        (item) =>
          item.directory ||
          (!ref.directory &&
            /\.ya?ml$/i.test(item.name) &&
            join(dir, item.name) !== source),
      )
      .map((item) => ({
        path: prefix + item.name + (item.directory ? "/" : ""),
        directory: item.directory,
      }));
  }

  function parents(target: string) {
    return [...links].flatMap(([path, refs]) =>
      refs
        .filter((link) => link.targets.includes(target))
        .map((link) => ({ path, link })),
    );
  }

  async function load() {
    if ((await entry(configuration))?.directory === false)
      await scan(configuration);
    for (const key of parsed.keys()) if (!links.has(key)) parsed.delete(key);
    return {
      links,
      limited,
      suggestions,
      parents,
      secretRefs: (path: string) => parsed.get(path)?.secrets ?? [],
    };
  }
  return load();
}
export type Project = Awaited<ReturnType<typeof project>>;
