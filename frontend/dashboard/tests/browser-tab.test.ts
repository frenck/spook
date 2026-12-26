import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import { isNotLoaded } from "@spook/shared/websocket/command";
import {
  isSettingsNotLoaded,
  subscribeSpookSettings,
} from "@spook/shared/websocket/settings-subscribe";
import {
  BrowserTab,
  followBrowserTab,
  ownTitle,
  pageConnection,
  RETRY_AFTER,
  startBrowserTab,
} from "../src/browser-tab";

// An image uploaded as the icon, and where Home Assistant serves its copies.
const IMAGE_ID = "0123456789abcdef0123456789abcdef";
const TAB_ICON = `/api/image/serve/${IMAGE_ID}/256x256`;
const OTHER_ICON = "/api/image/serve/fedcba9876543210fedcba9876543210/256x256";

const DASH = "\u2013";

// What the bundle hands in.
const calls = { subscribeSpookSettings, isSettingsNotLoaded, isNotLoaded };

// The head the frontend serves, with what matters here.
const HEAD = `
  <title>Home Assistant</title>
  <link rel="icon" href="/static/icons/favicon.ico" />
  <link rel="apple-touch-icon" href="/static/icons/favicon-apple-180x180.png" />
  <link rel="mask-icon" href="/static/icons/mask-icon.svg" />
`;

const icon = () =>
  document.head.querySelector('link[rel="icon"]')?.getAttribute("href");

const appleIcon = () =>
  document.head
    .querySelector('link[rel="apple-touch-icon"]')
    ?.getAttribute("href");

/**
 * Makes the icon link the way Home Assistant serves the page with Spook's
 * icon in it, for Safari: with the icon Home Assistant had there.
 */
const servedWithSpooksIcon = () => {
  const link = document.head.querySelector('link[rel="icon"]');
  link?.setAttribute("href", TAB_ICON);
  link?.setAttribute(
    "data-spook-home-assistant-href",
    "/static/icons/favicon.ico",
  );
  link?.setAttribute("data-spook-href", TAB_ICON);
};

/** Lets the observer hear what changed, the way a browser does after a task. */
const observed = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Navigates, the way the frontend writes the title of the next page. */
const navigate = async (page: string) => {
  document.title = `${page} ${DASH} Home Assistant`;
  await observed();
};

// Every watcher a test starts, a tab of its own or one a follower makes.
// Stopped after each test, also one that failed halfway: left watching, it
// would write the title of the next test's head.
const NativeObserver = globalThis.MutationObserver;
const observers: MutationObserver[] = [];

beforeEach(() => {
  document.head.innerHTML = HEAD;
  vi.stubGlobal(
    "MutationObserver",
    class extends NativeObserver {
      public constructor(callback: MutationCallback) {
        super(callback);
        observers.push(this);
      }
    },
  );
});

afterEach(() => {
  for (const observer of observers.splice(0)) {
    observer.disconnect();
  }
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ownTitle", () => {
  it("keeps the name of the page, and swaps Home Assistant", () => {
    expect(ownTitle(`Settings ${DASH} Home Assistant`, "Beach house")).toBe(
      `Settings ${DASH} Beach house`,
    );
  });

  it("swaps a title that is only Home Assistant", () => {
    expect(ownTitle("Home Assistant", "Beach house")).toBe("Beach house");
  });

  it("leaves a title the frontend did not write alone", () => {
    expect(ownTitle("My own panel", "Beach house")).toBe("My own panel");
    expect(ownTitle("Home Assistant fans", "Beach house")).toBe(
      "Home Assistant fans",
    );
  });
});

describe("the browser tab", () => {
  it("changes nothing while nothing is set", async () => {
    const tab = new BrowserTab();
    tab.set({ title: null, icon: null });
    await navigate("Energy");

    expect(document.title).toBe(`Energy ${DASH} Home Assistant`);
    expect(icon()).toBe("/static/icons/favicon.ico");
    tab.stop();
  });

  it("keeps the title in step with every navigation", async () => {
    document.title = `Overview ${DASH} Home Assistant`;
    const tab = new BrowserTab();

    tab.set({ title: "Beach house", icon: null });
    expect(document.title).toBe(`Overview ${DASH} Beach house`);

    await navigate("Settings");
    expect(document.title).toBe(`Settings ${DASH} Beach house`);

    await navigate("Energy");
    expect(document.title).toBe(`Energy ${DASH} Beach house`);
    tab.stop();
  });

  it("swaps one title for another, and gives the frontend's back", async () => {
    const tab = new BrowserTab();
    await navigate("Settings");

    tab.set({ title: "Beach house", icon: null });
    tab.set({ title: "Cabin", icon: null });
    expect(document.title).toBe(`Settings ${DASH} Cabin`);

    tab.set({ title: null, icon: null });
    expect(document.title).toBe(`Settings ${DASH} Home Assistant`);

    // And it stays the frontend's from then on.
    await navigate("Energy");
    expect(document.title).toBe(`Energy ${DASH} Home Assistant`);
    tab.stop();
  });

  it("does not write the title over and over", async () => {
    const tab = new BrowserTab();
    tab.set({ title: "Beach house", icon: null });
    const writes = vi.spyOn(document, "title", "set");

    await navigate("Settings");
    await observed();
    await observed();

    // The frontend's write, and Spook's one answer to it.
    expect(writes).toHaveBeenCalledTimes(2);
    expect(document.title).toBe(`Settings ${DASH} Beach house`);
    tab.stop();
  });

  it("follows a page whose title reads the same as Spook's", async () => {
    // A title somebody set that looks like one of the frontend's. Opening
    // that page writes the very text Spook wrote: still a navigation.
    const own = `Settings ${DASH} Home Assistant`;
    const tab = new BrowserTab();
    tab.set({ title: own, icon: null });
    expect(document.title).toBe(own);

    await navigate("Settings");
    expect(document.title).toBe(`Settings ${DASH} ${own}`);

    tab.set({ title: null, icon: null });
    expect(document.title).toBe(`Settings ${DASH} Home Assistant`);
    tab.stop();
  });

  it("keeps a navigation that lands right before a change of the title", async () => {
    const tab = new BrowserTab();
    tab.set({ title: "Beach house", icon: null });

    // The frontend writes, and the new title arrives before the observer
    // passed the write on.
    document.title = `Energy ${DASH} Home Assistant`;
    tab.set({ title: "Cabin", icon: null });
    expect(document.title).toBe(`Energy ${DASH} Cabin`);

    await observed();
    tab.set({ title: null, icon: null });
    expect(document.title).toBe(`Energy ${DASH} Home Assistant`);
    tab.stop();
  });

  it("is not fooled by another change in the head", async () => {
    const tab = new BrowserTab();
    await navigate("Settings");
    tab.set({ title: "Beach house", icon: null });

    // Like a style a card adds.
    document.head.append(document.createElement("style"));
    await observed();
    expect(document.title).toBe(`Settings ${DASH} Beach house`);

    tab.set({ title: null, icon: null });
    expect(document.title).toBe(`Settings ${DASH} Home Assistant`);
    tab.stop();
  });

  it("settles on a title with spaces the browser collapses", async () => {
    // A browser reads `document.title` back with its runs of spaces
    // collapsed. happy-dom does not, so the test does it the browser's way.
    let owner: object | null = document;
    while (owner && !Object.prototype.hasOwnProperty.call(owner, "title")) {
      owner = Object.getPrototypeOf(owner) as object | null;
    }
    const native = Object.getOwnPropertyDescriptor(owner ?? {}, "title");
    Object.defineProperty(document, "title", {
      configurable: true,
      get: () => (native?.get?.call(document) as string).replace(/ {2,}/g, " "),
      set: (value: string) => native?.set?.call(document, value),
    });

    try {
      const tab = new BrowserTab();
      tab.set({ title: "Beach  house", icon: null });
      const writes = vi.spyOn(document, "title", "set");

      await navigate("Settings");
      await observed();
      await observed();

      expect(writes).toHaveBeenCalledTimes(2);
      expect(document.title).toBe(`Settings ${DASH} Beach house`);

      tab.set({ title: null, icon: null });
      expect(document.title).toBe(`Settings ${DASH} Home Assistant`);
      tab.stop();
    } finally {
      // The spy first: it puts back what it found, which is this test's.
      vi.restoreAllMocks();
      // @ts-expect-error The instance property goes, the prototype's stays.
      delete document.title;
    }
  });

  it("finds the title the way the test before left it: the document's own", () => {
    // The test before swaps the title for one that reads like a browser.
    // Nothing of that may reach the tests after it.
    expect(Object.prototype.hasOwnProperty.call(document, "title")).toBe(false);
  });

  it("leaves a tab running, the way a test that fails halfway does", () => {
    new BrowserTab().set({ title: "Beach house", icon: null });
    expect(document.title).toBe("Beach house");
  });

  it("finds no tab of the test before still writing the title", async () => {
    await navigate("Energy");
    expect(document.title).toBe(`Energy ${DASH} Home Assistant`);
  });

  it("leaves an icon it never replaced alone", () => {
    const tab = new BrowserTab();
    tab.set({ title: "Beach house", icon: null });

    // Like a theme, or Browser Mod.
    document.head
      .querySelector('link[rel="icon"]')
      ?.setAttribute("href", "/local/theme.png");
    tab.set({ title: "Cabin", icon: null });
    expect(icon()).toBe("/local/theme.png");

    tab.stop();
    expect(icon()).toBe("/local/theme.png");
  });

  it("leaves an icon written after its own alone once cleared", () => {
    const tab = new BrowserTab();
    tab.set({ title: null, icon: TAB_ICON });

    document.head
      .querySelector('link[rel="icon"]')
      ?.setAttribute("href", "/local/theme.png");
    tab.set({ title: null, icon: null });
    expect(icon()).toBe("/local/theme.png");
    tab.stop();
  });

  it("swaps the icon of the tab, and leaves the home screen's alone", () => {
    const tab = new BrowserTab();

    tab.set({ title: null, icon: TAB_ICON });
    expect(icon()).toBe(TAB_ICON);
    expect(appleIcon()).toBe("/static/icons/favicon-apple-180x180.png");

    tab.set({ title: null, icon: OTHER_ICON });
    expect(icon()).toBe(OTHER_ICON);

    tab.set({ title: null, icon: null });
    expect(icon()).toBe("/static/icons/favicon.ico");
    tab.stop();
  });

  it("puts Home Assistant's own back on a page served with Spook's icon", () => {
    servedWithSpooksIcon();
    const tab = new BrowserTab();

    tab.set({ title: null, icon: TAB_ICON });
    expect(icon()).toBe(TAB_ICON);

    tab.set({ title: null, icon: OTHER_ICON });
    expect(icon()).toBe(OTHER_ICON);

    tab.set({ title: null, icon: null });
    expect(icon()).toBe("/static/icons/favicon.ico");
    tab.stop();
  });

  it("clears an icon the page was served with, before it set one", () => {
    servedWithSpooksIcon();
    const tab = new BrowserTab();

    // Cleared between Home Assistant serving the page and the bundle asking.
    tab.set({ title: null, icon: null });
    expect(icon()).toBe("/static/icons/favicon.ico");
    tab.stop();
  });

  it("leaves an icon written over the one it was served with alone", () => {
    servedWithSpooksIcon();
    document.head
      .querySelector('link[rel="icon"]')
      ?.setAttribute("href", "/local/theme.png");
    const tab = new BrowserTab();

    tab.set({ title: null, icon: null });
    expect(icon()).toBe("/local/theme.png");
    tab.stop();
  });

  it("puts back only a path on this server", () => {
    servedWithSpooksIcon();
    document.head
      .querySelector('link[rel="icon"]')
      ?.setAttribute("data-spook-home-assistant-href", "javascript:alert(1)");
    const tab = new BrowserTab();

    tab.set({ title: null, icon: null });
    expect(icon()).toBe(TAB_ICON);
    tab.stop();
  });

  it("puts Home Assistant's own back once it stops", async () => {
    const tab = new BrowserTab();
    await navigate("Settings");
    tab.set({ title: "Beach house", icon: TAB_ICON });

    tab.stop();

    expect(document.title).toBe(`Settings ${DASH} Home Assistant`);
    expect(icon()).toBe("/static/icons/favicon.ico");

    // And it no longer follows.
    await navigate("Energy");
    expect(document.title).toBe(`Energy ${DASH} Home Assistant`);
  });
});

/** A connection that hands out the settings subscription to the test. */
const fakeConnection = () => {
  let send: ((event: unknown) => void) | undefined;
  const stops: ReturnType<typeof vi.fn>[] = [];
  let ready: (() => void) | undefined;

  const subscribeMessage = vi.fn(
    (callback: (event: unknown) => void, message: { type: string }) => {
      expect(message).toEqual({ type: "spook/settings/subscribe" });
      send = callback;
      const stop = vi.fn(() => Promise.resolve());
      stops.push(stop);
      return Promise.resolve(stop);
    },
  );

  const connection = {
    subscribeMessage,
    subscribeEvents: vi.fn(),
    addEventListener: vi.fn((type: string, callback: () => void) => {
      if (type === "ready") {
        ready = callback;
      }
    }),
    removeEventListener: vi.fn(),
  } as unknown as HomeAssistant["connection"];

  return {
    connection,
    subscribeMessage,
    stops,
    send: (event: unknown) => send?.(event),
    reconnect: () => ready?.(),
  };
};

const settings = (title: string | null, icon: string | null = null) => ({
  settings: {
    low_battery_level: 20,
    browser_tab_title: title,
    browser_tab_icon: icon,
  },
});

describe("following Spook's settings", () => {
  it("shows what Spook has set, and whatever it changes to", async () => {
    const fake = fakeConnection();
    await navigate("Settings");
    const stop = followBrowserTab(fake.connection, calls);

    fake.send(settings("Beach house", IMAGE_ID));
    expect(document.title).toBe(`Settings ${DASH} Beach house`);
    // The smallest copy Home Assistant serves of the uploaded image.
    expect(icon()).toBe(TAB_ICON);

    fake.send(settings(null));
    expect(document.title).toBe(`Settings ${DASH} Home Assistant`);
    expect(icon()).toBe("/static/icons/favicon.ico");
    stop();
  });

  it("keeps what was set while Spook reloads, and asks again", async () => {
    vi.useFakeTimers();
    const fake = fakeConnection();
    const stop = followBrowserTab(fake.connection, calls);
    fake.send(settings("Beach house"));

    fake.send({ not_loaded: true });
    expect(document.title).toBe("Beach house");

    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    expect(fake.subscribeMessage).toHaveBeenCalledTimes(2);

    fake.send(settings("Cabin"));
    expect(document.title).toBe("Cabin");
    stop();
  });

  it("starts over after a reconnect", async () => {
    const fake = fakeConnection();
    const stop = followBrowserTab(fake.connection, calls);
    await Promise.resolve();

    fake.reconnect();
    await Promise.resolve();

    expect(fake.subscribeMessage).toHaveBeenCalledTimes(2);
    expect(fake.stops[0]).toHaveBeenCalled();
    stop();
  });

  it("asks again while Spook is not there yet", async () => {
    vi.useFakeTimers();
    const fake = fakeConnection();
    fake.subscribeMessage.mockRejectedValueOnce({ code: "unknown_command" });

    const stop = followBrowserTab(fake.connection, calls);
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);

    expect(fake.subscribeMessage).toHaveBeenCalledTimes(2);
    stop();
  });

  it("asks less and less often while Spook is away, and at once when it is back", async () => {
    vi.useFakeTimers();
    const fake = fakeConnection();
    const answers = fake.subscribeMessage.getMockImplementation()!;
    fake.subscribeMessage.mockRejectedValue({ code: "unknown_command" });
    const stop = followBrowserTab(fake.connection, calls);

    // After 0, 5, 15, 35, 75, 155 and 315 seconds, then every five minutes.
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(fake.subscribeMessage).toHaveBeenCalledTimes(7);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(fake.subscribeMessage).toHaveBeenCalledTimes(7 + 24 * 12);

    // A new connection starts over, and so does a Spook that answered.
    fake.reconnect();
    await vi.advanceTimersByTimeAsync(0);
    fake.subscribeMessage.mockClear();
    fake.subscribeMessage.mockImplementation(answers);
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    expect(fake.subscribeMessage).toHaveBeenCalledOnce();
    fake.send(settings("Beach house"));
    fake.send({ not_loaded: true });
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    expect(fake.subscribeMessage).toHaveBeenCalledTimes(2);
    stop();
  });

  it("stops following, and gives the tab back", async () => {
    const fake = fakeConnection();
    const stop = followBrowserTab(fake.connection, calls);
    fake.send(settings("Beach house", IMAGE_ID));
    await Promise.resolve();

    stop();
    await Promise.resolve();

    expect(fake.stops[0]).toHaveBeenCalled();
    expect(document.title).toBe("Home Assistant");
    expect(icon()).toBe("/static/icons/favicon.ico");
  });
});

describe("starting", () => {
  it("follows once, with the bundle on the page twice", async () => {
    const fake = fakeConnection();
    const page = window as unknown as {
      hassConnection?: Promise<{ conn: HomeAssistant["connection"] }>;
    };
    page.hassConnection = Promise.resolve({ conn: fake.connection });

    try {
      // The bundle of the page, and the one of a dashboard resource.
      startBrowserTab(calls);
      startBrowserTab(calls);
      await observed();

      expect(fake.subscribeMessage).toHaveBeenCalledTimes(1);
    } finally {
      delete page.hassConnection;
      delete (window as unknown as Record<symbol, unknown>)[
        Symbol.for("spook.browser-tab")
      ];
    }
  });

  it("waits for a connection the frontend sets after the bundle ran", async () => {
    const fake = fakeConnection();
    const page = window as unknown as {
      hassConnection?: Promise<{ conn: HomeAssistant["connection"] }>;
    };

    try {
      // The app of the frontend, and so this bundle, ran before its core.
      startBrowserTab(calls);
      await observed();
      expect(fake.subscribeMessage).not.toHaveBeenCalled();

      const connection = Promise.resolve({ conn: fake.connection });
      page.hassConnection = connection;
      await observed();

      expect(fake.subscribeMessage).toHaveBeenCalledTimes(1);
      // The frontend reads back what it set, as a plain property again.
      expect(page.hassConnection).toBe(connection);
      expect(
        Object.getOwnPropertyDescriptor(window, "hassConnection")?.writable,
      ).toBe(true);
    } finally {
      delete page.hassConnection;
      delete (window as unknown as Record<symbol, unknown>)[
        Symbol.for("spook.browser-tab")
      ];
    }
  });

  it("lets somebody else waiting for the connection hear about it too", async () => {
    const fake = fakeConnection();
    const page = window as unknown as {
      hassConnection?: Promise<{ conn: HomeAssistant["connection"] }>;
    };

    try {
      const first = pageConnection();
      const second = pageConnection();

      const connection = Promise.resolve({ conn: fake.connection });
      page.hassConnection = connection;

      await expect(first).resolves.toEqual({ conn: fake.connection });
      await expect(second).resolves.toEqual({ conn: fake.connection });
      expect(page.hassConnection).toBe(connection);
    } finally {
      delete page.hassConnection;
    }
  });
});
