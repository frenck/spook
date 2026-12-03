/**
 * Your own title and icon in the browser tab, as set on the Settings page of
 * Spook's panel. For somebody with several Home Assistants in as many tabs,
 * or a tablet on the wall that should say which one it is.
 *
 * Only the head of the document: its `<title>` and its `<link rel="icon">`.
 * Nothing of Home Assistant's own elements, so the sidebar keeps saying
 * Home Assistant. The bundle loads after the page, so the first moment of a
 * page, and the login page, show Home Assistant's own too.
 *
 * The frontend writes a new title on every navigation: the name of the
 * page, a separator, and "Home Assistant" (`setPageTitle` in
 * `src/state/panel-title-mixin.ts`). Spook keeps the name of the page and
 * swaps the "Home Assistant" part for the title somebody set, right after
 * every write: it watches the title, it never polls it.
 *
 * The installed app, its name and its icon in the manifest, is the
 * integration's half (`custom_components/spook/browser_tab.py`).
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { imageUrl } from "@spook/shared/image-upload";
import { isNotLoaded } from "@spook/shared/websocket/command";
import {
  isSettingsNotLoaded,
  subscribeSpookSettings,
} from "@spook/shared/websocket/settings-subscribe";

type Connection = HomeAssistant["connection"];

/** What the tab shows, as Spook has it set: `null` for Home Assistant's own. */
export interface BrowserTabSettings {
  title: string | null;
  /** Where the icon is served, a copy of the uploaded image. */
  icon: string | null;
}

const HOME_ASSISTANT = "Home Assistant";
// How the frontend puts the name of the page in front: an en dash between
// spaces, the one character that says it is Home Assistant's title.
const SEPARATOR = " \u2013 ";

/** How long to wait before asking again, while Spook reloads or starts. */
export const RETRY_AFTER = 5000;

/**
 * Returns the title with "Home Assistant" swapped for the title somebody
 * set, keeping the name of the page in front of it. A title the frontend
 * did not write, like one of a custom panel, stays what it is.
 */
export const ownTitle = (title: string, own: string): string => {
  if (title === HOME_ASSISTANT) {
    return own;
  }

  const suffix = `${SEPARATOR}${HOME_ASSISTANT}`;
  if (title.endsWith(suffix)) {
    return `${title.slice(0, -suffix.length)}${SEPARATOR}${own}`;
  }

  return title;
};

/** Keeps the title and the icon of one document what Spook has set. */
export class BrowserTab {
  private _settings: BrowserTabSettings = { title: null, icon: null };

  // The newest title the frontend wrote, to swap again with another title
  // set, or to put back once none is.
  private _frontendTitle: string;

  // The newest title Spook wrote, as the browser reads it back: with its
  // runs of spaces collapsed. Writing it is a change of the title too, and
  // this tells that one apart from one of the frontend.
  private _written?: string;

  // The icons of the page as Home Assistant had them, to put back.
  private readonly _frontendIcons = new Map<HTMLLinkElement, string | null>();

  private readonly _observer: MutationObserver;

  public constructor(private readonly _document: Document = document) {
    this._frontendTitle = _document.title;

    // The frontend writes `document.title`, which swaps the text inside
    // `<title>`. The whole head, in case a page puts a `<title>` of its own
    // in place of that one.
    this._observer = new MutationObserver(() => this._titleChanged());
    this._observer.observe(_document.head, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  }

  /** Shows what is set now, or Home Assistant's own for what is not. */
  public set(settings: BrowserTabSettings): void {
    this._settings = settings;
    this._writeTitle();
    this._writeIcon();
  }

  /** Stops watching, and puts Home Assistant's own title and icon back. */
  public stop(): void {
    this._observer.disconnect();
    this._settings = { title: null, icon: null };
    this._writeTitle();
    this._writeIcon();
  }

  private _titleChanged(): void {
    const title = this._document.title;
    if (title === this._written) {
      return;
    }

    this._frontendTitle = title;
    this._written = undefined;
    this._writeTitle();
  }

  private _writeTitle(): void {
    const own = this._settings.title;
    const wanted = own ? ownTitle(this._frontendTitle, own) : undefined;

    // Nothing set: the frontend's title, if Spook's is still showing.
    if (wanted === undefined) {
      if (
        this._written !== undefined &&
        this._document.title === this._written
      ) {
        this._written = undefined;
        this._document.title = this._frontendTitle;
      }
      return;
    }

    if (this._document.title !== wanted) {
      this._document.title = wanted;
      this._written = this._document.title;
    }
  }

  private _writeIcon(): void {
    const { icon } = this._settings;

    // `icon` and `shortcut icon`, not `apple-touch-icon` or `mask-icon`: those
    // are for a home screen and a pinned tab of Safari, read once.
    const links =
      this._document.head.querySelectorAll<HTMLLinkElement>(
        'link[rel~="icon"]',
      );

    for (const link of links) {
      if (!this._frontendIcons.has(link)) {
        this._frontendIcons.set(link, link.getAttribute("href"));
      }

      const href = icon ?? this._frontendIcons.get(link);
      if (href === null || href === undefined) {
        link.removeAttribute("href");
      } else if (link.getAttribute("href") !== href) {
        link.setAttribute("href", href);
      }
    }
  }
}

// What Home Assistant answers while Spook has not registered its commands
// yet, like right after Home Assistant started.
const isUnknownCommand = (error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === "unknown_command";

/**
 * Follows Spook's settings over this connection, and keeps the tab of this
 * document in step with them. Returns what stops it.
 *
 * Asked again when Spook comes back after a reload, and after a reconnect.
 * What was set stays shown in between: a reload does not change it.
 */
export const followBrowserTab = (
  connection: Connection,
  tab: BrowserTab = new BrowserTab(),
): (() => void) => {
  let generation = 0;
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

  const retryLater = () => {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(subscribe, RETRY_AFTER);
  };

  // The connection subscribes again by itself after a reconnect, but a Spook
  // that is not ready yet refuses, and that refusal reaches nobody. So it
  // starts over.
  const subscribe = () => {
    drop();
    clearTimeout(retryTimer);
    retryTimer = undefined;
    const current = ++generation;

    // Only `hass.connection` is used: there is no `hass` out here.
    const hass = { connection } as HomeAssistant;
    unsubscribe = subscribeSpookSettings(hass, (event) => {
      if (current !== generation) {
        return;
      }

      if (isSettingsNotLoaded(event)) {
        drop();
        retryLater();
        return;
      }

      // A tab shows 16 or 32 pixels, or a few times that on a sharp screen.
      // The smallest copy Home Assistant serves is plenty.
      const icon = event.settings.browser_tab_icon;
      tab.set({
        title: event.settings.browser_tab_title,
        icon: icon === null ? null : imageUrl(icon, 256),
      });
    }).catch((error: unknown) => {
      if (current !== generation) {
        return undefined;
      }

      // Spook reloads, or has not started yet.
      if (isNotLoaded(error) || isUnknownCommand(error)) {
        retryLater();
        return undefined;
      }

      // Asking does not work at all. The tab stays Home Assistant's own.
      console.error("Spook could not follow its browser tab settings", error);
      return undefined;
    });
  };

  connection.addEventListener("ready", subscribe);
  subscribe();

  return () => {
    connection.removeEventListener("ready", subscribe);
    clearTimeout(retryTimer);
    drop();
    tab.stop();
  };
};

// Shared by every copy of the bundle on the page: `Symbol.for` hands each
// the same one.
const STARTED = Symbol.for("spook.browser-tab");

type PageConnection = Promise<{ conn: Connection }>;

/**
 * The connection the frontend opens for every page, once it has one.
 *
 * The page loads the frontend's core, which sets `window.hassConnection`,
 * and its app, which loads this bundle, side by side. The app can be first
 * (the frontend handles that case itself, in `_initializeHass`), so the
 * connection may not be there yet. Then this waits for the frontend to set
 * it: a setter in its place, swapped back for the plain property on the
 * first write.
 */
export const pageConnection = (): PageConnection => {
  const page = window as unknown as { hassConnection?: PageConnection };
  if (page.hassConnection) {
    return page.hassConnection;
  }

  return new Promise((resolve) => {
    // Somebody else may be waiting the same way. They hear about it too.
    const waiting = Object.getOwnPropertyDescriptor(window, "hassConnection");

    Object.defineProperty(window, "hassConnection", {
      configurable: true,
      enumerable: true,
      get: () => waiting?.get?.call(window),
      set: (connection: PageConnection) => {
        Object.defineProperty(window, "hassConnection", {
          configurable: true,
          enumerable: true,
          writable: true,
          value: connection,
        });
        waiting?.set?.call(window, connection);
        resolve(connection);
      },
    });
  });
};

/**
 * Starts following, over the connection the frontend opens for every page.
 * The bundle has no `hass` of its own: that only reaches elements.
 */
export const startBrowserTab = (): void => {
  // The bundle can be on a page twice, like from the page and from a
  // dashboard resource. A second follower would take the first one's title
  // and icon for Home Assistant's own, and put those back.
  const page = window as unknown as Record<symbol, boolean | undefined>;
  if (page[STARTED]) {
    return;
  }
  page[STARTED] = true;

  pageConnection()
    .then(({ conn }) => followBrowserTab(conn))
    .catch(() => {
      // No connection, no settings: the tab stays Home Assistant's own.
    });
};
