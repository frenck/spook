/**
 * The `spook:` icons, cut in chunks when the bundle builds.
 *
 * `design/icons/icons.py` writes them a file a family: the names with their
 * keywords into the integration, the paths next to the set. That keeps two
 * pull requests that draw different things out of each other's files. A
 * family is no good as a chunk, though: the loader would first have to know
 * which family a name is in. So the build puts them back together, and cuts
 * them by the alphabet, the way `icon-loader.ts` looks a name up.
 *
 * `virtual:spook-icons` is what the set imports: where each chunk starts,
 * and how to load it and the list. Only that loads with the bundle.
 */
import { readdirSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Plugin } from "vite";

// From the folder of this file, not its URL: a test runs it in a page made
// up by happy-dom, where the URL is not a file.
const NAMES = resolve(
  import.meta.dirname,
  "../../custom_components/spook/icon_sets/spook",
);
const PATHS = resolve(import.meta.dirname, "../dashboard/src/icons/spook");

// The ghost leads the list, in the order he was drawn.
const GHOST = "ghost.json";

// How much path data goes in a chunk, before compression: about 5 KB
// gzipped. Smaller means a dashboard with a few icons downloads less, and
// the bundle carries one more `from` for every chunk.
export const CHUNK_SIZE = 16_000;

const ID = "virtual:spook-icons";
const RESOLVED = `\0${ID}`;
const LIST = `${ID}/spook-icon-list`;
const CHUNK = `${ID}/spook-icons-`;

interface IconListItem {
  name: string;
  keywords: string[];
}

/** Every entry of the files of a folder, but the notice that they are made. */
function read(
  folder: string,
  watch: (file: string) => void,
): Map<string, [string, unknown][]> {
  const families = new Map<string, [string, unknown][]>();
  for (const file of readdirSync(folder)
    .filter((name) => name.endsWith(".json"))
    .sort()) {
    const path = join(folder, file);
    watch(path);
    const entries = Object.entries(
      JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>,
    ).filter(([name]) => !name.startsWith("_"));
    families.set(file, entries);
  }
  return families;
}

/** The names for the picker: the ghost first, the rest by name. */
export function iconList(
  watch: (file: string) => void = () => {},
): IconListItem[] {
  const families = read(NAMES, watch);
  const toItem = ([name, keywords]: [string, unknown]): IconListItem => ({
    name,
    keywords: keywords as string[],
  });

  const ghost = (families.get(GHOST) ?? []).map(toItem);
  const rest = [...families]
    .filter(([file]) => file !== GHOST)
    .flatMap(([, entries]) => entries.map(toItem))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  return [...ghost, ...rest];
}

/**
 * The paths cut in chunks: sorted the way JavaScript compares strings, and
 * a new chunk wherever the one before is full.
 */
export function iconChunks(
  watch: (file: string) => void = () => {},
  size = CHUNK_SIZE,
): Record<string, string>[] {
  const paths = [...read(PATHS, watch).values()]
    .flat()
    .sort(([a], [b]) => (a < b ? -1 : 1)) as [string, string][];

  const chunks: Record<string, string>[] = [];
  let current: Record<string, string> = {};
  let filled = 0;
  for (const [name, path] of paths) {
    if (filled >= size) {
      chunks.push(current);
      current = {};
      filled = 0;
    }
    current[name] = path;
    filled += name.length + path.length;
  }
  chunks.push(current);
  return chunks;
}

export function spookIcons(): Plugin {
  return {
    name: "spook-icons",
    async writeBundle({ dir }) {
      // The integration reads drawings without running the browser's chunks.
      // No page imports this index, so it needs no HTTP compression copies.
      if (dir) {
        const paths = Object.assign({}, ...iconChunks());
        await writeFile(join(dir, "spook-icons.json"), JSON.stringify(paths));
      }
    },
    resolveId(id) {
      return id === ID || id.startsWith(`${ID}/`) ? `\0${id}` : undefined;
    },
    load(id) {
      if (!id.startsWith(RESOLVED)) {
        return undefined;
      }
      const watch = (file: string) => this.addWatchFile(file);

      if (id === `\0${LIST}`) {
        return `export default ${JSON.stringify(iconList(watch))};`;
      }

      const chunks = iconChunks(watch);
      if (id.startsWith(`\0${CHUNK}`)) {
        const index = Number(id.slice(CHUNK.length + 1));
        return `export default ${JSON.stringify(chunks[index])};`;
      }

      // A name the list has and no chunk does is drawn as nothing, quietly.
      const names = new Set(chunks.flatMap((chunk) => Object.keys(chunk)));
      const missing = iconList().filter(({ name }) => !names.has(name));
      if (missing.length) {
        this.error(
          `No path for ${missing.map(({ name }) => name).join(", ")}: run python3 design/icons/icons.py`,
        );
      }

      const table = chunks
        .map(
          (chunk, index) =>
            `{from:${JSON.stringify(index ? Object.keys(chunk)[0] : "")},load:()=>import("${CHUNK}${index}")}`,
        )
        .join(",");
      return [
        `export const list = () => import("${LIST}").then((module) => module.default);`,
        `export const chunks = [${table}];`,
      ].join("\n");
    },
  };
}

const SINGLE = "virtual:spook-icon/";

/**
 * One icon of the set, by its name: `virtual:spook-icon/xray` is the path
 * of `spook:xray`. For the panel, which carries only the icons it names,
 * where a family's JSON would bring along all of that family: a name with
 * a hyphen is not an export of a JSON module, so it takes the whole file.
 * A name the set does not have fails the build.
 */
export function spookIcon(): Plugin {
  return {
    name: "spook-icon",
    resolveId(id) {
      return id.startsWith(SINGLE) ? `\0${id}` : undefined;
    },
    load(id) {
      if (!id.startsWith(`\0${SINGLE}`)) {
        return undefined;
      }

      const name = id.slice(SINGLE.length + 1);
      const watch = (file: string) => this.addWatchFile(file);
      for (const entries of read(PATHS, watch).values()) {
        const found = entries.find(([key]) => key === name);
        if (found) {
          return `export default ${JSON.stringify(found[1])};`;
        }
      }
      this.error(`spook:${name} is not an icon of the set`);
    },
  };
}
