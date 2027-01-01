import { t } from "../../i18n.ts";
import { readAtOnce } from "../configuration-folder/protocol.ts";
import { type ProjectFiles, projectPaths, resolvePath } from "./paths.ts";
import { indexFile, type ParsedFile } from "./project-file.ts";
import { type Place, placeOf } from "./project-owners.ts";
import type { Include } from "./tags.ts";

export type Link = Include & { targets: string[]; problem?: string };

const samePlace = (one: Place, other: Place) =>
  one.domain === other.domain &&
  one.area === other.area &&
  one.named === other.named;

// Reads files and everything they include, up to a limit. What is in `parsed`
// already, and did not change, is not read again.
export function projectScan(
  files: ProjectFiles,
  parsed: Map<string, ParsedFile>,
) {
  const paths = projectPaths(files);
  const { entry, expand } = paths;
  const links = new Map<string, Link[]>();
  let characters = 0;
  let edges = 0;
  let limited = false;

  async function resolve(source: string, link: Link) {
    const path = resolvePath(source, link.path);
    if (path === undefined) {
      link.problem = t("Spook skips hidden, private and external paths.");
      return;
    }
    const target = await entry(path);
    if (limited || paths.missesFolders) return;
    if (!target) {
      link.problem = link.directory
        ? t(
            "Include directory not found or unavailable. A missing directory contributes no entries.",
          )
        : t("Include target not found or unavailable.");
    } else if (
      target.directory !== link.directory ||
      (!target.directory && link.path.endsWith("/"))
    ) {
      link.problem = link.directory
        ? t("Expected a directory.")
        : t("Expected a YAML file.");
    } else if (link.directory) {
      await expand(path, link.targets);
    } else if (/\.ya?ml$/i.test(path)) {
      link.targets.push(path);
    } else if (!/\.json$/i.test(path)) {
      link.problem = t("Spook only follows YAML files.");
    }
  }

  // On a disk, a file that changed is not in `parsed` any more. A home says in
  // its listing which version it has.
  function known(path: string, place: Place) {
    const file = parsed.get(path);
    if (!files.home || !file) return file;
    if (file.version && file.version === files.home.versionOf(path))
      return samePlace(file, place) ? file : undefined;
  }

  // One reader for the whole scan, so a home gives every file once.
  const wanted = new Set<string>();
  let readHome = files.home?.readerOf(wanted);
  const readFile = async (path: string) =>
    readHome?.(path) ?? { text: await files.read(path), version: undefined };

  function want(paths: string[], place: Place) {
    for (const path of paths)
      if (!links.has(path) && !known(path, place)) wanted.add(path);
  }

  // The files that these includes name one by one.
  async function wantNamed(source: string, includes: Link[]) {
    const named = includes
      .filter(({ directory }) => !directory)
      .map((link) => ({ link, path: resolvePath(source, link.path) ?? "" }));
    await files.home?.lookAhead(named.map(({ path }) => path));
    // Without a version its folder is not listed yet, or the file is not there.
    for (const { link, path } of named)
      if (/\.ya?ml$/i.test(path) && files.home?.versionOf(path))
        want([path], placeOf(link));
  }

  // Only keep fresh buffers until this scan has resolved every owner.
  const buffers = new Map<string, string>();
  const active = new Set<string>();
  async function read(path: string, place: Place) {
    if (links.has(path) || limited) return;
    if (links.size >= 512) {
      limited = true;
      return;
    }
    let file = known(path, place);
    if (!file) {
      const { text, version } = await readFile(path);
      if (text.length > 1_000_000 || characters + text.length > 4_000_000) {
        limited = true;
        return;
      }
      buffers.set(path, text);
      file = { ...indexFile(path, text, place, files.open?.(path)), version };
    }
    // In the order of the walk, also when it was known before.
    parsed.delete(path);
    parsed.set(path, file);
    characters += file.length;
    if (characters > 4_000_000) {
      limited = true;
      return;
    }
    const refs: Link[] = file.includes.map((ref) => ({ ...ref, targets: [] }));
    links.set(path, refs);
    active.add(path);
    for (const [index, link] of refs.entries()) {
      if (limited || paths.missesFolders) break;
      if (files.home && index % readAtOnce === 0)
        await wantNamed(path, refs.slice(index, index + readAtOnce));
      try {
        await resolve(path, link);
        edges += Math.max(1, link.targets.length);
        if (edges > 4096) {
          limited = true;
          break;
        }
        if (files.home) want(link.targets, placeOf(link));
        // Visit in order so cycles, budgets and ownership remain independent of
        // how many files come in one answer.
        for (const target of link.targets) {
          if (active.has(target)) {
            link.problem = t("Circular include through {0}.", target);
          } else {
            // A broken sibling must not hide valid files in a directory include.
            try {
              await read(target, placeOf(link));
            } catch {
              link.problem = t("Could not read {0}.", target);
            }
          }
          if (limited || paths.missesFolders) break;
        }
      } catch {
        link.problem = t("Could not read the included YAML.");
      }
    }
    active.delete(path);
  }

  // Undefined when the file cannot be read, and then the project is incomplete.
  async function textOf(path: string) {
    if (buffers.has(path)) return buffers.get(path);
    const file = await readFile(path).catch(() => undefined);
    if (!file || file.version === parsed.get(path)?.version) return file?.text;
    files.home?.changed();
  }

  // A home gives these together, once the text of one is needed.
  function needTexts(paths: string[]) {
    wanted.clear();
    for (const path of paths) if (!buffers.has(path)) wanted.add(path);
  }

  // A cached child may have a new owner after just its parent changed.
  // Reclassify its outgoing links before propagating to the next level.
  async function reindex(path: string, place: Place) {
    let file = parsed.get(path);
    const refs = links.get(path);
    if (!file || !refs) return;
    if (!samePlace(file, place)) {
      // What else its parent includes mostly gets another place too.
      if (files.home && !wanted.has(path))
        for (const refs of links.values()) {
          const siblings = refs.flatMap(({ targets }) => targets);
          if (siblings.includes(path)) needTexts(siblings);
        }
      const text = await textOf(path);
      if (text === undefined || text.length !== file.length) {
        limited = true;
        parsed.delete(path);
        return;
      }
      file = { ...file, ...indexFile(path, text, place, files.open?.(path)) };
      // The text may change on disk between collecting edges and reindexing.
      if (
        file.includes.length !== refs.length ||
        file.includes.some(
          (ref, i) =>
            ref.tag !== refs[i].tag ||
            ref.path !== refs[i].path ||
            ref.start !== refs[i].start ||
            ref.end !== refs[i].end,
        )
      ) {
        limited = true;
        parsed.delete(path);
        return;
      }
      parsed.set(path, file);
    }
    for (const [i, ref] of file.includes.entries()) {
      refs[i].area = ref.area;
      refs[i].domain = ref.domain;
    }
  }

  return {
    links,
    paths,
    read,
    reindex,
    textOf,
    needTexts,
    stop() {
      limited = true;
    },
    forgetTexts() {
      buffers.clear();
      readHome = undefined;
    },
    get limited() {
      return limited || paths.limited;
    },
  };
}
