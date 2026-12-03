import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BROWSER_DASHBOARD_COOKIE } from "@spook/shared/browser-dashboard";
import { openBrowserDashboard } from "../src/browser-dashboard";

/**
 * The browser opened this page at `opened`, and the address bar says
 * `current` now. Those differ once the app went somewhere before the
 * bundle loaded.
 */
const openedAt = (opened: string, current = opened) => {
  vi.spyOn(window.performance, "getEntriesByType").mockReturnValue([
    { name: new URL(opened, window.location.origin).href } as PerformanceEntry,
  ]);
  window.history.replaceState(null, "", current);
};

/** Every `location-changed` the redirect fires, with its detail. */
const listen = () => {
  const heard: unknown[] = [];
  window.addEventListener("location-changed", (event) => {
    heard.push((event as CustomEvent).detail);
  });
  return heard;
};

/** The dashboard picked for this browser, as the panel saves it. */
const choose = (path: string) => {
  document.cookie = `${BROWSER_DASHBOARD_COOKIE}=${path}; Path=/`;
};

beforeEach(() => {
  document.cookie = `${BROWSER_DASHBOARD_COOKIE}=; Path=/; Max-Age=0`;
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as { navigation?: unknown }).navigation;
});

/**
 * A browser with the Navigation API, and this many history entries of this
 * page: one when the app only rewrote the address, more once somebody went
 * to another page.
 */
const withEntries = (count: number) => {
  Object.defineProperty(window, "navigation", {
    configurable: true,
    value: {
      entries: () => [
        { sameDocument: false },
        ...Array.from({ length: count }, () => ({ sameDocument: true })),
      ],
    },
  });
};

describe("opening the dashboard of this browser", () => {
  it("goes to it when the browser opens the root address", () => {
    choose("dashboard-hallway");
    openedAt("/");
    const heard = listen();

    expect(openBrowserDashboard()).toBe(true);

    expect(window.location.pathname).toBe("/dashboard-hallway");
    expect(heard).toEqual([{ replace: true }]);
  });

  it("takes the place of the root address, so Back does not come back", () => {
    choose("dashboard-hallway");
    openedAt("/");
    window.history.replaceState({ kept: true }, "", "/");
    const entries = window.history.length;

    openBrowserDashboard();

    expect(window.history.length).toBe(entries);
    expect(window.history.state).toEqual({ kept: true });
  });

  it("keeps the query and the hash, like the login and the app's handshake", () => {
    choose("energy");
    openedAt("/?external_auth=1#top");

    openBrowserDashboard();

    expect(window.location.pathname).toBe("/energy");
    expect(window.location.search).toBe("?external_auth=1");
    expect(window.location.hash).toBe("#top");
  });

  it("leaves it to Home Assistant without a dashboard for this browser", () => {
    openedAt("/");
    const heard = listen();

    expect(openBrowserDashboard()).toBe(false);

    expect(window.location.pathname).toBe("/");
    expect(heard).toEqual([]);
  });

  it("opens a link to a page as it is", () => {
    choose("dashboard-hallway");
    openedAt("/config/automation/dashboard");

    expect(openBrowserDashboard()).toBe(false);

    expect(window.location.pathname).toBe("/config/automation/dashboard");
  });

  it("opens a reload of the default dashboard as it is", () => {
    choose("dashboard-hallway");
    openedAt("/home");

    expect(openBrowserDashboard()).toBe(false);

    expect(window.location.pathname).toBe("/home");
  });

  it("takes over from the default dashboard the app showed first", () => {
    // A late bundle: Home Assistant put its default in place of the root
    // address already.
    choose("dashboard-hallway");
    openedAt("/?external_auth=1", "/home/overview?external_auth=1");
    withEntries(1);
    const heard = listen();

    expect(openBrowserDashboard()).toBe(true);

    expect(window.location.pathname).toBe("/dashboard-hallway");
    expect(window.location.search).toBe("?external_auth=1");
    expect(heard).toEqual([{ replace: true }]);
  });

  it("leaves a page somebody went to before it loaded", () => {
    choose("dashboard-hallway");
    openedAt("/", "/config/areas/dashboard");
    withEntries(2);

    expect(openBrowserDashboard()).toBe(false);

    expect(window.location.pathname).toBe("/config/areas/dashboard");
  });

  it("leaves the app be once it moved on, without the Navigation API", () => {
    // It cannot tell the default dashboard from a page somebody went to.
    choose("dashboard-hallway");
    openedAt("/", "/home");

    expect(openBrowserDashboard()).toBe(false);

    expect(window.location.pathname).toBe("/home");
  });

  it("leaves the app on the dashboard when it is there already", () => {
    choose("dashboard-hallway");
    openedAt("/", "/dashboard-hallway/kitchen");
    withEntries(1);
    const heard = listen();

    expect(openBrowserDashboard()).toBe(false);

    expect(window.location.pathname).toBe("/dashboard-hallway/kitchen");
    expect(heard).toEqual([]);
  });

  it("renews the choice on every load, also of another page", () => {
    openedAt("/config/automation/dashboard");
    const written: string[] = [];
    const jar = {
      get cookie() {
        return `${BROWSER_DASHBOARD_COOKIE}=dashboard-hallway`;
      },
      set cookie(line: string) {
        written.push(line);
      },
    };
    const page = new Proxy(window, {
      get(target, key) {
        if (key === "document") {
          return jar;
        }
        const value = Reflect.get(target, key, target) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    openBrowserDashboard(page);

    expect(written).toEqual([
      `${BROWSER_DASHBOARD_COOKIE}=dashboard-hallway; Path=/; Max-Age=34560000; SameSite=Strict`,
    ]);
  });

  it("never leads out of Home Assistant", () => {
    for (const stored of ["//example.com", "https://example.com", "a/b", ""]) {
      choose(stored);
      openedAt("/");

      expect(openBrowserDashboard()).toBe(false);
      expect(window.location.href).toBe(`${window.location.origin}/`);
    }
  });

  it("does nothing in a browser that refuses cookies", () => {
    openedAt("/");
    const page = new Proxy(window, {
      get(target, key) {
        if (key === "document") {
          return {
            get cookie(): string {
              throw new DOMException("No cookies here", "SecurityError");
            },
          };
        }
        const value = Reflect.get(target, key, target) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    expect(openBrowserDashboard(page)).toBe(false);

    expect(window.location.pathname).toBe("/");
  });

  it("goes by the address bar when the browser keeps no record of it", () => {
    choose("dashboard-hallway");
    vi.spyOn(window.performance, "getEntriesByType").mockReturnValue([]);

    expect(openBrowserDashboard()).toBe(true);

    expect(window.location.pathname).toBe("/dashboard-hallway");
  });
});
