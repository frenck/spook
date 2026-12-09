/**
 * How an icon set of Spook tells the frontend it exists.
 *
 * Somebody writes `spook:ghost` in an icon field. The frontend's `ha-icon`
 * splits off the prefix and asks `window.customIcons.spook` for `ghost`; the
 * icon picker asks every prefix in there for its list. That is the hook:
 * `src/data/custom_icons.ts` in the frontend, there since 2020, the one every
 * icon integration uses. It is not in the developer documentation.
 *
 * Every file in `icons/` is one set, with a default export made by
 * `defineIconSet`. The entry finds those files by itself, like it finds the
 * elements. The prefix and every name in a set are forever once shipped:
 * people save them in their configuration.
 *
 * A set is cut in chunks so it can grow. Only the definition here loads on
 * every page; the paths come from a chunk the first time an icon of it
 * shows, and the list for the picker when the picker opens. A set of a
 * dozen icons is one chunk, a set of thousands is cut by the alphabet, and
 * the loader is the same for both. For thousands, where each chunk starts
 * is a few KB itself: that loads with the first icon too.
 */

/** An icon as the frontend draws it: one path, filled. */
export interface CustomIcon {
  path: string;
  secondaryPath?: string;
  viewBox?: string;
}

/** What the icon picker lists, and searches by. */
export interface IconListItem {
  name: string;
  keywords?: string[];
}

/** An entry of `window.customIcons`, as `ha-icon` and the picker use it. */
interface CustomIconHelpers {
  getIcon: (name: string) => Promise<CustomIcon>;
  getIconList?: () => Promise<IconListItem[]>;
}

declare global {
  interface Window {
    customIcons?: Record<string, CustomIconHelpers>;
  }
}

/**
 * The icons in one chunk, by name: the path, or the path with a `viewBox`
 * of its own, for a set whose icons are not all drawn on the same grid.
 */
export type IconPaths = Record<string, string | CustomIcon>;

/** Part of a set: the names from `from` up to where the next chunk starts. */
export interface IconChunk {
  from: string;
  load: () => Promise<{ default: IconPaths }>;
}

export interface IconSetDefinition {
  prefix: string;
  /** Without one, the frontend's own: `0 0 24 24`. */
  viewBox?: string;
  /** Every icon in the set, for the picker. */
  list: () => Promise<IconListItem[]>;
  /**
   * Sorted by `from`, the first from the empty string. Or what loads them,
   * the first time an icon of the set is asked for.
   */
  chunks: IconChunk[] | (() => Promise<IconChunk[]>);
}

export const defineIconSet = (
  definition: IconSetDefinition,
): IconSetDefinition => definition;

/**
 * The chunk that would hold a name: the last one that starts at or before it.
 * Compared the way JavaScript compares strings, so a set cuts its chunks in
 * that same order.
 */
export const chunkFor = (
  chunks: IconChunk[],
  name: string,
): IconChunk | undefined => {
  let found: IconChunk | undefined;
  for (const chunk of chunks) {
    if (chunk.from <= name) {
      found = chunk;
    }
  }
  return found;
};

/** What the frontend gets for a set: the two calls it makes. */
export const iconHelpers = (set: IconSetDefinition): CustomIconHelpers => {
  const loading = new Map<IconChunk, Promise<IconPaths>>();
  const warned = new Set<string>();
  let chunks: Promise<IconChunk[]> | undefined;

  const loadChunks = (): Promise<IconChunk[]> => {
    if (!chunks) {
      const loaded =
        typeof set.chunks === "function"
          ? set.chunks()
          : Promise.resolve(set.chunks);
      chunks = loaded;
      // Forgotten when it fails, like a chunk below.
      loaded.catch(() => {
        chunks = undefined;
      });
    }
    return chunks;
  };

  const load = (chunk: IconChunk): Promise<IconPaths> => {
    let paths = loading.get(chunk);
    if (!paths) {
      paths = chunk.load().then((module) => module.default);
      loading.set(chunk, paths);
      // Forgotten when it fails, so the next icon tries again: the network
      // can come back, a page reload is not needed for that.
      paths.catch(() => loading.delete(chunk));
    }
    return paths;
  };

  return {
    getIcon: async (name) => {
      const chunk = chunkFor(await loadChunks(), name);
      const paths = chunk ? await load(chunk) : {};

      // Own names only: `constructor` is not an icon.
      if (!Object.prototype.hasOwnProperty.call(paths, name)) {
        // An empty spot is all the frontend shows for a name it cannot
        // draw, so say it once where somebody looking for it will look.
        if (!warned.has(name)) {
          warned.add(name);
          console.warn(`Spook has no icon called ${set.prefix}:${name}`);
        }
        return { path: "" };
      }

      const icon = paths[name];
      return typeof icon === "string"
        ? { path: icon, viewBox: set.viewBox }
        : { ...icon, viewBox: icon.viewBox ?? set.viewBox };
    },
    getIconList: set.list,
  };
};

/**
 * Puts the sets where the frontend looks, keyed by file.
 *
 * Into the object that is there, never a new one: the frontend holds on to
 * the one it found when it loaded. A prefix that is there already stays as
 * it is, so the bundle loaded twice on a page changes nothing.
 */
export const registerIconSets = (
  sets: Record<string, IconSetDefinition>,
): void => {
  const icons = (window.customIcons ??= {});

  for (const [file, set] of Object.entries(sets)) {
    try {
      if (!(set.prefix in icons)) {
        icons[set.prefix] = iconHelpers(set);
      }
    } catch (error) {
      console.error(`Spook could not register ${file}`, error);
    }
  }
};
