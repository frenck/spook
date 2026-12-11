/**
 * Icons people pick themselves, drawn the way Home Assistant draws them:
 * `mdi:`, Spook's `spook:` and `my:`, and any set somebody installed, like
 * `phu:`.
 *
 * The panel runs in an iframe of its own. Home Assistant's `ha-icon` is not
 * defined in there, and one made by the page around it cannot render in
 * here: its styles belong to the other document, and the browser refuses
 * to share them. So the panel draws the path itself, from where `ha-icon`
 * gets it. Material Design Icons from the files Home Assistant serves at
 * `/static/mdi/`, the same ones its own picker and `ha-icon` read, so the
 * names always match the version it has. Every other set from
 * `window.customIcons` of the page around the iframe, where icon sets
 * register (`src/data/custom_icons.ts` in the frontend), or the older
 * `window.customIconsets`.
 *
 * None of it is in the bundle. It loads when a picker opens or an icon
 * shows.
 */
import { isIcon } from "./sidebar";

/** An icon as `ha-icon` draws it. */
export interface IconDrawing {
  path: string;
  secondaryPath?: string;
  viewBox?: string;
}

/** One icon the picker lists. */
export interface IconOption {
  /** Like `spook:ghost`. */
  icon: string;
  /** In lower case, for the search. */
  keywords: string[];
}

interface IconListItem {
  name: string;
  keywords?: string[];
}

interface CustomIconSet {
  getIcon: (name: string) => Promise<IconDrawing>;
  getIconList?: () => Promise<IconListItem[]>;
}

type HomeAssistantWindow = Window & {
  customIcons?: Record<string, CustomIconSet>;
  /** The older way to register a set: only how to draw an icon. */
  customIconsets?: Record<string, CustomIconSet["getIcon"]>;
};

/**
 * The prefixes `ha-icon` draws from Material Design Icons. `hass:` and the
 * others are old names for the same set (`MDI_PREFIXES`,
 * `src/data/iconsets.ts` in the frontend).
 */
const MDI_PREFIXES = ["mdi", "hass", "hassio", "hademo"];

const SPOOK_PREFIX = "spook";

const MDI_FILES = "/static/mdi/";

/**
 * The page around the iframe, where Home Assistant runs. The panel's own
 * window when there is none, like in `npm run dev` and the tests.
 */
const homeAssistantWindow = (): HomeAssistantWindow => {
  try {
    if ((window.parent as HomeAssistantWindow).customIcons) {
      return window.parent;
    }
  } catch {
    // Another origin. Never in Home Assistant, which serves both.
  }
  return window;
};

/**
 * Every set Home Assistant draws: those in `customIcons`, and those that
 * still register the older way, in `customIconsets`, which draw but list
 * nothing. A prefix in both is the one in `customIcons`, like in the
 * frontend (`src/data/custom_icons.ts`).
 */
const customIconSets = (): Record<string, CustomIconSet> => {
  const { customIcons = {}, customIconsets = {} } = homeAssistantWindow();

  const sets: Record<string, CustomIconSet> = {};
  for (const [prefix, getIcon] of Object.entries(customIconsets)) {
    if (typeof getIcon === "function") {
      sets[prefix] = { getIcon };
    }
  }
  return { ...sets, ...customIcons };
};

/**
 * Home Assistant serves these with a month of cache headers. The chunks
 * have a hash in their name, so a cached one is always right. The list and
 * the index of the chunks do not: after an update of Home Assistant, a
 * cached index points at chunks that are gone. Those two are asked again
 * every time, which costs a "not modified" while they are the same.
 *
 * A file that takes longer than this, the whole download included, is
 * given up on: one that never answers, like while Home Assistant restarts
 * behind a proxy, would otherwise hold every icon after it. Long enough
 * for the list, the biggest, on a phone far from home.
 */
const MDI_TIMEOUT = 30_000;

const fetchJson = async <Answer>(
  file: string,
  cache: RequestCache = "default",
): Promise<Answer> => {
  const url = new URL(MDI_FILES + file, homeAssistantWindow().location.origin);
  const response = await fetch(url, {
    cache,
    signal: AbortSignal.timeout(MDI_TIMEOUT),
  });
  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}`);
  }
  return (await response.json()) as Answer;
};

// Own names only: `constructor` is no icon, and no set either.
const ownProperty = (object: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(object, key);

/**
 * Whether the icon is one this panel can draw: a set and a name, of a set
 * Home Assistant has right now. Anything else gets a placeholder, never the
 * text in its place.
 */
export const canDraw = (icon: string | undefined): icon is string => {
  if (!icon || !isIcon(icon)) {
    return false;
  }

  const prefix = icon.split(":")[0]!;
  return MDI_PREFIXES.includes(prefix) || ownProperty(customIconSets(), prefix);
};

interface MdiPart {
  /** Where the chunk starts. The first one has none. */
  start?: string;
  file: string;
}

let mdiParts: Promise<MdiPart[]> | undefined;
const mdiChunks = new Map<string, Promise<Record<string, string>>>();

/** A promise kept for the next one who asks, and forgotten once it fails. */
const remembered = <Value>(
  load: () => Promise<Value>,
  forget: () => void,
): Promise<Value> => {
  const promise = load();
  promise.catch(forget);
  return promise;
};

/**
 * The path of a Material Design icon, from the chunk Home Assistant would
 * look it up in: the last one that starts at or before the name
 * (`findIconChunk`, `src/data/iconsets.ts` in the frontend).
 */
const mdiDrawing = async (name: string): Promise<IconDrawing | undefined> => {
  mdiParts ??= remembered(
    () =>
      fetchJson<{ parts: MdiPart[] }>("iconMetadata.json", "no-cache").then(
        ({ parts }) => parts,
      ),
    () => (mdiParts = undefined),
  );
  const parts = await mdiParts;

  let file = parts[0]?.file;
  for (const part of parts) {
    if (part.start !== undefined && name < part.start) {
      break;
    }
    file = part.file;
  }
  if (!file) {
    return undefined;
  }

  let chunk = mdiChunks.get(file);
  if (!chunk) {
    chunk = remembered(
      () => fetchJson<Record<string, string>>(`${file}.json`),
      () => {
        mdiChunks.delete(file);
        // A chunk that is gone, after an update of Home Assistant, means
        // the index is old too: the next icon asks for both again.
        mdiParts = undefined;
      },
    );
    mdiChunks.set(file, chunk);
  }
  const paths = await chunk;
  const path = ownProperty(paths, name) ? paths[name] : undefined;
  return typeof path === "string" && path ? { path } : undefined;
};

/**
 * What the sets answered this session, by icon: a drawing, or undefined for
 * an icon its set does not have. A page that comes back draws its icons in
 * the frame it shows in, not one later. A set that did not answer, like
 * while Home Assistant restarts, leaves nothing here: the next time asks
 * again.
 */
const answers = new Map<string, IconDrawing | undefined>();

/**
 * What its set answered for this icon earlier this session, without
 * waiting: undefined when it was never asked, or did not answer.
 */
export const drawnBefore = (
  icon: string,
): { drawing: IconDrawing | undefined } | undefined =>
  answers.has(icon) ? { drawing: answers.get(icon) } : undefined;

/**
 * What the set of an icon answers for it now, like `drawnBefore`: undefined
 * when it does not answer, a drawing of undefined when it has no such icon.
 */
export const askIcon = async (
  icon: string,
): Promise<{ drawing: IconDrawing | undefined } | undefined> => {
  if (!canDraw(icon)) {
    return undefined;
  }

  const [prefix, name] = icon.split(":") as [string, string];
  try {
    const answer = MDI_PREFIXES.includes(prefix)
      ? await mdiDrawing(name)
      : await customIconSets()[prefix]!.getIcon(name);
    const drawing = answer?.path ? answer : undefined;
    answers.set(icon, drawing);
    return { drawing };
  } catch {
    return undefined;
  }
};

/**
 * How to draw an icon, or undefined when its set does not have it, or does
 * not answer.
 */
export const drawIcon = async (
  icon: string,
): Promise<IconDrawing | undefined> => (await askIcon(icon))?.drawing;

const toOptions = (prefix: string, list: IconListItem[]): IconOption[] =>
  list.map(({ name, keywords }) => ({
    icon: `${prefix}:${name}`,
    keywords: (keywords ?? []).map((keyword) => keyword.toLowerCase()),
  }));

let mdiList: Promise<IconOption[]> | undefined;

const mdiOptions = (): Promise<IconOption[]> => {
  mdiList ??= remembered(
    () =>
      fetchJson<IconListItem[]>("iconList.json", "no-cache").then((list) =>
        toOptions("mdi", list),
      ),
    () => (mdiList = undefined),
  );
  return mdiList.catch(() => []);
};

/**
 * A set that fails to list leaves out only itself, like in Home Assistant's
 * own picker. Asked every time a picker opens: a set can come in later, and
 * Spook's lists the keywords of the language somebody uses right now.
 */
const customOptions = async (
  prefix: string,
  set: CustomIconSet,
): Promise<IconOption[]> => {
  try {
    if (typeof set.getIconList !== "function") {
      return [];
    }
    return toOptions(prefix, await set.getIconList());
  } catch {
    return [];
  }
};

/**
 * Every icon to pick from: Spook's own first, then Material Design Icons,
 * then the other sets by prefix, each in the order its set lists them.
 * Leaves out the sets of the prefixes in `without`, for who has their list
 * from elsewhere, like the Icons tab its `my:` icons.
 */
export const loadIconOptions = async ({
  without = [],
}: { without?: readonly string[] } = {}): Promise<IconOption[]> => {
  const sets = Object.entries(customIconSets()).filter(
    ([prefix]) => !without.includes(prefix),
  );
  const others = sets
    .filter(([prefix]) => prefix !== SPOOK_PREFIX)
    .sort(([a], [b]) => a.localeCompare(b));
  const spook = sets.filter(([prefix]) => prefix === SPOOK_PREFIX);

  const [spookOptions, mdi, ...rest] = await Promise.all([
    Promise.all(spook.map(([prefix, set]) => customOptions(prefix, set))),
    mdiOptions(),
    ...others.map(([prefix, set]) => customOptions(prefix, set)),
  ]);
  return [...spookOptions.flat(), ...mdi, ...rest.flat()];
};

/**
 * The icons that match what somebody typed: every word in the name or in a
 * keyword, in any case. Those with every word in the name come first, the
 * rest keep the order they were listed in.
 */
export const searchIcons = <Option extends IconOption>(
  options: Option[],
  search: string,
): Option[] => {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return options;
  }

  const byName: Option[] = [];
  const byKeyword: Option[] = [];
  for (const option of options) {
    const inName = (word: string) => option.icon.includes(word);
    if (words.every(inName)) {
      byName.push(option);
      continue;
    }

    const found = words.every(
      (word) =>
        inName(word) ||
        option.keywords.some((keyword) => keyword.includes(word)),
    );
    if (found) {
      byKeyword.push(option);
    }
  }
  return [...byName, ...byKeyword];
};
