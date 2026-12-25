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
 * every write: it watches the title, it never polls it. Spook's own writes
 * it does not hear: it takes those from the watcher as it makes them. So
 * any write it hears is the frontend's, even one that reads the same.
 *
 * The installed app, its name and its icon in the manifest, is the
 * integration's half (`custom_components/spook/frontend/browser_tab.py`).
 *
 * Safari never looks at an icon a script sets, so Home Assistant serves the
 * page with Spook's icon in it already (`index_page.py`). Its link says
 * which icon Home Assistant had there, for when the icon is cleared, and
 * which icon Spook served, to tell it still shows.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { imageUrl } from "@spook/shared/image-upload";
import type { isNotLoaded } from "@spook/shared/websocket/command";
import type {
  isSettingsNotLoaded,
  subscribeSpookSettings,
} from "@spook/shared/websocket/settings-subscribe";

type Connection = HomeAssistant["connection"];

/**
 * What following needs of Spook's websocket, handed in by the bundle. The
 * bundle has these already, for its elements. Imported here as well, they
 * would go in a chunk of their own: one more file every page loads.
 */
export interface SettingsCalls {
  subscribeSpookSettings: typeof subscribeSpookSettings;
  isSettingsNotLoaded: typeof isSettingsNotLoaded;
  isNotLoaded: typeof isNotLoaded;
}

/** What the tab shows, as Spook has it set: `null` for Home Assistant's own. */
export interface BrowserTabSettings {
  title: string | null;
  /** Where the icon is served, a copy of the uploaded image. */
  icon: string | null;
}

const HOME_ASSISTANT = "Home Assistant";
// What the icon link of a page served with Spook's icon says Home
// Assistant's own was.
const HOME_ASSISTANT_HREF = "data-spook-home-assistant-href";
const SPOOK_HREF = "data-spook-href";
// How the frontend puts the name of the page in front: an en dash between
// spaces, the one character that says it is Home Assistant's title.
const SEPARATOR = " \u2013 ";

/** How long to wait before asking again, while Spook reloads or starts. */
export const RETRY_AFTER = 5000;
// Somebody can also have turned Spook off, and a tablet on the wall would go
// on asking for months. So it waits twice as long each time, up to this.
const LONGEST_WAIT = 5 * 60 * 1000;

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

  // Whether the title showing is one Spook wrote, to put the frontend's
  // back once none is set.
  private _showing = false;

  // The title Spook last wrote, as it wrote it.
  private _wanted?: string;

  // The icons of the page Spook replaced, as they were, to put back. Weak: a
  // link the frontend drops goes with it.
  private readonly _frontendIcons = new WeakMap<
    HTMLLinkElement,
    string | null
  >();

  // The icon Spook last wrote, to tell its own from one written after it.
  private _writtenIcon?: string;

  private readonly _observer: MutationObserver;

  public constructor(private readonly _document: Document = document) {
    this._frontendTitle = _document.title;

    // Served with Spook's icon in it: as if Spook wrote it, over Home
    // Assistant's own. Only while it still shows: an icon a theme wrote
    // over it before this ran is the theme's.
    for (const link of this._iconLinks()) {
      const served = link.getAttribute(SPOOK_HREF);
      const own = homeAssistantIcon(link);
      if (
        served !== null &&
        own !== undefined &&
        link.getAttribute("href") === served
      ) {
        this._frontendIcons.set(link, own);
        this._writtenIcon = served;
      }
    }

    // The frontend writes `document.title`, which swaps the text inside
    // `<title>`. The whole head, in case a page puts a `<title>` of its own
    // in place of that one.
    this._observer = new MutationObserver((records) => {
      if (this._heard(records)) {
        this._writeTitle();
      }
    });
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
    // A write of the frontend not passed on yet is the one to put back.
    this._heard(this._observer.takeRecords());
    this._observer.disconnect();
    this._settings = { title: null, icon: null };
    this._writeTitle();
    this._writeIcon();
  }

  /**
   * Takes in what the watcher saw, and returns whether the frontend wrote
   * the title. Spook's own writes are never in there.
   */
  private _heard(records: MutationRecord[]): boolean {
    if (!records.some(isOfTheTitle)) {
      return false;
    }

    this._frontendTitle = this._document.title;
    this._showing = false;
    return true;
  }

  private _writeTitle(): void {
    // A write of the frontend the watcher did not pass on yet comes first:
    // after Spook's own, it would be taken for one of Spook's.
    this._heard(this._observer.takeRecords());

    const own = this._settings.title;
    const wanted = own ? ownTitle(this._frontendTitle, own) : undefined;

    // Nothing set: the frontend's title, if Spook's is still showing.
    if (wanted === undefined) {
      if (this._showing) {
        this._showing = false;
        this._write(this._frontendTitle);
      }
      return;
    }

    // Compared as written: a browser reads a title back with its runs of
    // spaces collapsed, so the same title can read different.
    if (!this._showing || this._wanted !== wanted) {
      this._write(wanted);
      this._showing = true;
      this._wanted = wanted;
    }
  }

  /**
   * The icon links of the page. `icon` and `shortcut icon`, not
   * `apple-touch-icon` or `mask-icon`: those are for a home screen and a
   * pinned tab of Safari, read once.
   */
  private _iconLinks(): NodeListOf<HTMLLinkElement> {
    return this._document.head.querySelectorAll<HTMLLinkElement>(
      'link[rel~="icon"]',
    );
  }

  /** Writes the title, and keeps the watcher from passing that write on. */
  private _write(title: string): void {
    this._document.title = title;
    this._observer.takeRecords();
  }

  private _writeIcon(): void {
    const { icon } = this._settings;

    for (const link of this._iconLinks()) {
      const current = link.getAttribute("href");

      if (icon) {
        if (!this._frontendIcons.has(link)) {
          this._frontendIcons.set(link, current);
        }
        if (current !== icon) {
          link.setAttribute("href", icon);
        }
        continue;
      }

      // Only one Spook replaced, and only while it still shows Spook's: an
      // icon written after it, like by a theme or Browser Mod, stays.
      if (!this._frontendIcons.has(link)) {
        continue;
      }
      const original = this._frontendIcons.get(link);
      this._frontendIcons.delete(link);
      if (current !== this._writtenIcon) {
        continue;
      }
      if (original === null || original === undefined) {
        link.removeAttribute("href");
      } else {
        link.setAttribute("href", original);
      }
    }

    this._writtenIcon = icon ?? undefined;
  }
}

/**
 * The icon Home Assistant had on a link it served with Spook's, as the link
 * says. A path on this server without HTML in it, the way Home Assistant
 * writes it: anything else is not put in an `href`.
 */
const homeAssistantIcon = (link: HTMLLinkElement): string | undefined => {
  const own = link.getAttribute(HOME_ASSISTANT_HREF);
  if (
    own === null ||
    !own.startsWith("/") ||
    own.startsWith("//") ||
    /["&<>]/.test(own)
  ) {
    return undefined;
  }

  return own;
};

/**
 * Whether a change in the head is one of the title: the text inside the
 * `<title>`, or a `<title>` put in or taken out.
 */
const isOfTheTitle = (record: MutationRecord): boolean => {
  const isTitle = (node: Node | null): boolean => node?.nodeName === "TITLE";

  if (record.type === "characterData") {
    return isTitle(record.target.parentNode);
  }

  return (
    isTitle(record.target) ||
    [...record.addedNodes, ...record.removedNodes].some(isTitle)
  );
};

// What Home Assistant answers while Spook has not registered its commands
// yet, like right after Home Assistant started.
const isUnknownCommand = (error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === "unknown_command";

/**
 * Follows Spook's settings over this connection, and keeps the tab of this
 * document in step with them. Returns what stops it.
 *
 * Asked again after a reconnect, and less and less often while Spook is away.
 * What was set stays shown in between: a reload does not change it.
 */
export const followBrowserTab = (
  connection: Connection,
  calls: SettingsCalls,
  tab: BrowserTab = new BrowserTab(),
): (() => void) => {
  const { subscribeSpookSettings, isSettingsNotLoaded, isNotLoaded } = calls;
  let generation = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let wait = RETRY_AFTER;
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
    retryTimer = setTimeout(subscribe, wait);
    wait = Math.min(wait * 2, LONGEST_WAIT);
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

      // It answers, so the next time it is away is a new one.
      wait = RETRY_AFTER;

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

  const reconnected = () => {
    wait = RETRY_AFTER;
    subscribe();
  };

  connection.addEventListener("ready", reconnected);
  subscribe();

  return () => {
    connection.removeEventListener("ready", reconnected);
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
export const startBrowserTab = (calls: SettingsCalls): void => {
  // The bundle can be on a page twice, like from the page and from a
  // dashboard resource. A second follower would take the first one's title
  // and icon for Home Assistant's own, and put those back.
  const page = window as unknown as Record<symbol, boolean | undefined>;
  if (page[STARTED]) {
    return;
  }
  page[STARTED] = true;

  pageConnection()
    .then(({ conn }) => followBrowserTab(conn, calls))
    .catch(() => {
      // No connection, no settings: the tab stays Home Assistant's own.
    });
};
