import { t } from "../../i18n.ts";
import { type ProjectFiles, projectPaths, resolvePath } from "./paths.ts";
import { indexFile, type ParsedFile } from "./project-file.ts";
import { type Place, placeOf } from "./project-owners.ts";
import type { Include } from "./tags.ts";

export type Link = Include & { targets: string[]; problem?: string };

// Reads files and everything they include, up to a limit. What is in `parsed`
// already is not read again.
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
    if (limited || paths.limited) return;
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
    } else link.problem = t("Spook only follows YAML files.");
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
    let file = parsed.get(path);
    if (!file) {
      const text = await files.read(path);
      if (text.length > 1_000_000 || characters + text.length > 4_000_000) {
        limited = true;
        return;
      }
      buffers.set(path, text);
      file = indexFile(path, text, place, files.open?.(path));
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
      if (limited || paths.limited) break;
      try {
        await resolve(path, link);
        edges += Math.max(1, link.targets.length);
        if (edges > 4096) {
          limited = true;
          break;
        }
        for (const [i, target] of link.targets.entries()) {
          // Only overlap I/O. Visit in order so cycles, budgets and ownership
          // remain independent of the order in which the requests finish.
          if (!parsed.has(target) && links.size < 512)
            files.prefetch?.(link.targets, i);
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
          if (limited || paths.limited) break;
        }
      } catch {
        link.problem = t("Could not read the included YAML.");
      }
    }
    active.delete(path);
  }

  // Undefined when the file cannot be read, and then the project is incomplete.
  async function textOf(path: string) {
    return buffers.get(path) ?? files.read(path).catch(() => undefined);
  }

  // A cached child may have a new owner after just its parent changed.
  // Reclassify its outgoing links before propagating to the next level.
  async function reindex(path: string, place: Place) {
    let file = parsed.get(path);
    const refs = links.get(path);
    if (!file || !refs) return;
    if (
      file.domain !== place.domain ||
      file.area !== place.area ||
      file.named !== place.named
    ) {
      const text = await textOf(path);
      if (text === undefined || text.length !== file.length) {
        limited = true;
        parsed.delete(path);
        return;
      }
      file = indexFile(path, text, place, files.open?.(path));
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
    stop() {
      limited = true;
    },
    forgetTexts: () => buffers.clear(),
    get limited() {
      return limited || paths.limited;
    },
  };
}
