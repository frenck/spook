/**
 * What the `my:` set loads the first time one of its icons shows: the
 * subscription that brings the icons and keeps them current. Its own chunk,
 * so a page without one of these icons does not load it.
 *
 * The browser never gets a file. Spook reads them, keeps the path data and
 * hands out that only, through a websocket subscription, with the keywords
 * and the old names of each. The first time an icon of the set shows, or
 * the picker opens, the page subscribes, and the first event is the whole
 * set. After that, every change to the folder sends the whole set again:
 * an icon saved, renamed or removed in Spook's panel, or a file dropped in
 * the folder.
 *
 * What a change does on an open page: an icon drawn after it is the new
 * one. An icon on screen already stays as it was, until it is drawn again:
 * `ha-icon` asks a set only when its `icon` changes, and there is no way
 * to tell it to ask again. The picker's list is loaded once per page, so
 * it needs a reload too.
 *
 * There is no `hass` here to ask with: the frontend asks a set for an icon
 * by its name and nothing else. So the subscription goes over the
 * connection the frontend opens for every page, `window.hassConnection`.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import type { LocalIcons } from "@spook/shared/websocket/local-icons-list";
import {
  isLocalIconsNotLoaded,
  subscribeLocalIcons,
} from "@spook/shared/websocket/local-icons-subscribe";
import type { IconListItem, IconPaths } from "./icon-loader";

type Connection = HomeAssistant["connection"];

declare global {
  interface Window {
    hassConnection?: Promise<{ conn: Connection }>;
  }
}

// While Spook reloads, or Home Assistant starts, its commands answer
// `not_loaded`, or are not there yet. The first ask waits that out a
// little: the picker waits for every set's list, so not forever. Once the
// set is there, the page keeps asking until Spook is back.
const RELOAD_TRIES = 5;
const RELOAD_WAIT = 2000;

// Spook reloads, or has not registered its commands yet. Not with
// `isNotLoaded` of the shared code: the main bundle has that, and this chunk
// importing it would split it off into one more file every page loads.
const isWorthWaitingFor = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "not_loaded" || code === "unknown_command";
};

// One object for the whole time the page is open, filled again on every
// change. The loader holds on to what the chunk handed it, and reads the
// names in it for every icon it is asked for.
const paths: IconPaths = {};
let list: IconListItem[] = [];

const take = ({ icons }: LocalIcons): void => {
  for (const name of Object.keys(paths)) {
    delete paths[name];
  }

  for (const { name, path, secondaryPath, viewBox, aliases } of icons) {
    const drawing = secondaryPath
      ? { path, secondaryPath, viewBox }
      : { path, viewBox };
    // A renamed icon draws for its old names too, so a dashboard that has
    // one keeps working. An icon of that name wins.
    for (const alias of aliases ?? []) {
      paths[alias] ??= drawing;
    }
    paths[name] = drawing;
  }

  // An old name is left out: the picker offers the name it has now.
  list = icons.map(({ name, keywords }) => ({ name, keywords }));
};

/**
 * Follows the set over the connection, for as long as the page is open.
 * Resolves once the first set is in.
 */
const follow = (connection: Connection): Promise<void> =>
  new Promise((resolve, reject) => {
    let generation = 0;
    let tries = 0;
    let loaded = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe: Promise<(() => Promise<void>) | undefined> | undefined;

    const drop = () => {
      generation++;
      const ending = unsubscribe;
      unsubscribe = undefined;

      // One Spook ended itself, or one lost with the connection, cannot be
      // ended twice. Home Assistant says so, and that is fine.
      ending
        ?.then((stop) => stop?.())
        .catch(() => {
          // Nothing left to end.
        });
    };

    const giveUp = (error: unknown) => {
      drop();
      connection.removeEventListener("ready", subscribe);
      reject(error);
    };

    const retryLater = (error: unknown) => {
      if (!loaded && ++tries >= RELOAD_TRIES) {
        giveUp(error);
        return;
      }
      clearTimeout(retryTimer);
      retryTimer = setTimeout(subscribe, RELOAD_WAIT);
    };

    // Again after every reconnect: Home Assistant may have restarted, and
    // the folder changed in the meantime. The first event has it all.
    function subscribe() {
      drop();
      clearTimeout(retryTimer);
      retryTimer = undefined;
      const current = ++generation;

      unsubscribe = subscribeLocalIcons({ connection }, (event) => {
        if (current !== generation) {
          return;
        }

        if (isLocalIconsNotLoaded(event)) {
          drop();
          retryLater(event);
          return;
        }

        take(event);
        loaded = true;
        tries = 0;
        resolve();
      }).catch((error: unknown) => {
        if (current !== generation) {
          return undefined;
        }

        if (isWorthWaitingFor(error)) {
          retryLater(error);
        } else if (!loaded) {
          giveUp(error);
        } else {
          // The icons that are there stay. A reconnect tries again.
          console.error("Spook could not follow your icons", error);
        }
        return undefined;
      });
    }

    connection.addEventListener("ready", subscribe);
    subscribe();
  });

let following: Promise<void> | undefined;

const localIcons = (): Promise<void> => {
  if (!following) {
    const connection = window.hassConnection;
    following = connection
      ? connection.then(({ conn }) => follow(conn))
      : Promise.reject(new Error("There is no connection to Home Assistant"));

    // Forgotten when it fails, like a chunk: the next icon asks again.
    following.catch(() => {
      following = undefined;
    });
  }
  return following;
};

/** The drawing of every icon, by its name and its old names. */
export const localIconPaths = (): Promise<{ default: IconPaths }> =>
  localIcons().then(() => ({ default: paths }));

/** Every icon, for the picker. */
export const localIconList = (): Promise<IconListItem[]> =>
  localIcons().then(() => list);
