/**
 * The `my:` icons: the SVG files in `spook/icons/` of the
 * configuration, `boat.svg` as `my:boat`.
 *
 * The browser never gets a file. Spook reads them, keeps the path data and
 * hands out that only, through a websocket command, with the keywords and
 * the old names of each. The whole set comes in
 * one answer, asked the first time an icon of it shows or the picker opens,
 * and kept for as long as the page is open: a file added later shows after
 * a reload of the page.
 *
 * There is no `hass` here to ask with: the frontend asks a set for an icon
 * by its name and nothing else. So the command goes over the connection
 * the frontend opens for every page, `window.hassConnection`.
 */
import {
  fetchLocalIcons,
  type LocalIcons,
} from "@spook/shared/websocket/local-icons-list";
import { defineIconSet, type IconPaths } from "../icon-loader";

interface HassConnection {
  conn: {
    sendMessagePromise: <Result>(message: { type: string }) => Promise<Result>;
  };
}

declare global {
  interface Window {
    hassConnection?: Promise<HassConnection>;
  }
}

let asking: Promise<LocalIcons> | undefined;

// While Spook reloads, its commands answer `not_loaded`. An icon on the page
// asks once and does not ask again, so the asking waits it out a little.
const RELOAD_TRIES = 5;
const RELOAD_WAIT = 2000;

const isReloading = (error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === "not_loaded";

const fetchWhileReloading = async (
  conn: HassConnection["conn"],
): Promise<LocalIcons> => {
  for (let tries = 1; ; tries++) {
    try {
      return await fetchLocalIcons({
        callWS: (message) => conn.sendMessagePromise(message),
      });
    } catch (error) {
      if (!isReloading(error) || tries >= RELOAD_TRIES) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, RELOAD_WAIT));
    }
  }
};

const localIcons = (): Promise<LocalIcons> => {
  if (!asking) {
    const connection = window.hassConnection;
    asking = connection
      ? connection.then(({ conn }) => fetchWhileReloading(conn))
      : Promise.reject(new Error("There is no connection to Home Assistant"));

    // Forgotten when it fails, like a chunk: Spook may be reloading, and the
    // next icon asks again.
    asking.catch(() => {
      asking = undefined;
    });
  }
  return asking;
};

export default defineIconSet({
  prefix: "my",
  // An old name is left out: the picker offers the name it has now.
  list: () =>
    localIcons().then(({ icons }) =>
      icons.map(({ name, keywords }) => ({ name, keywords })),
    ),
  chunks: [
    {
      from: "",
      load: () =>
        localIcons().then(({ icons }) => {
          const paths: IconPaths = {};
          for (const { name, path, secondaryPath, viewBox, aliases } of icons) {
            const drawing = secondaryPath
              ? { path, secondaryPath, viewBox }
              : { path, viewBox };
            // A renamed icon draws for its old names too, so a dashboard
            // that has one keeps working. An icon of that name wins.
            for (const alias of aliases ?? []) {
              paths[alias] ??= drawing;
            }
            paths[name] = drawing;
          }
          return { default: paths };
        }),
    },
  ],
});
