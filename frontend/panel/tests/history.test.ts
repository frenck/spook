import { flushPromises } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { defineComponent } from "vue";
import { createRouter } from "vue-router";
import {
  createHomeAssistantHistory,
  forwardOldLink,
  leavePanel,
  type MainWindow,
} from "../src/history";

const page = defineComponent({ render: () => null });
const routes = ["/", "/rules", "/repairs", "/xray", "/xray/area/:area"].map(
  (path) => ({
    path,
    component: page,
  }),
);

/** The main window, with a URL, back and forward, the way Home Assistant navigates it. */
const homeAssistant = (start: string) => {
  const events = new EventTarget();
  type State = Record<string, unknown> | null;
  const entries: { url: URL; state: State }[] = [
    { url: new URL(start, "http://ha.local"), state: null },
  ];
  let position = 0;

  const go = (url: URL, event: string) => {
    location.pathname = url.pathname;
    location.search = url.search;
    events.dispatchEvent(new Event(event));
  };
  const location = { pathname: "", search: "" };
  go(entries[0].url, "start");

  // Every entry keeps the path behind it in `from`, like Home Assistant's
  // own `navigate`. Replacing one keeps the `from` it had.
  const navigate = vi.fn(
    (
      path: string,
      options?: { replace?: boolean; data?: Record<string, unknown> },
    ) => {
      const url = new URL(path, "http://ha.local");
      const from = options?.replace
        ? entries[position].state?.from
        : location.pathname;
      const state =
        from === undefined
          ? (options?.data ?? null)
          : { ...options?.data, from };
      if (options?.replace) {
        entries[position] = { url, state };
      } else {
        entries.splice(++position, Infinity, { url, state });
      }
      go(url, "location-changed");
    },
  );

  const step = (steps: number) => {
    position += steps;
    go(entries[position].url, "popstate");
  };

  const mainWindow = {
    location,
    history: {
      get state() {
        return entries[position].state;
      },
      go: step,
    },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    customPanel: { navigate },
  } as unknown as MainWindow;

  return {
    mainWindow,
    navigate,
    back: () => step(-1),
    forward: () => step(1),
    /** The back arrow of Home Assistant's own pages. */
    arrow: (fallback: string) =>
      entries[position].state?.from === undefined
        ? navigate(fallback, { replace: true })
        : step(-1),
    leave: (path: string) =>
      go(new URL(path, "http://ha.local"), "location-changed"),
    url: () => location.pathname + location.search,
  };
};

const panel = async (start: string, prefix = "/spook", inside = "/") => {
  const main = homeAssistant(start);
  const { history, follow } = createHomeAssistantHistory(
    main.mainWindow,
    prefix,
    inside,
  );
  const router = createRouter({ history, routes });
  const stop = follow(router);
  await router.push(history.location);
  await router.isReady();
  return { ...main, router, stop };
};

describe("the panel's address in the main window", () => {
  it("opens on the page in the main window's URL, like after a reload", async () => {
    const { router, navigate } = await panel(
      "/spook/rules?rule=unknown_entity",
    );

    expect(router.currentRoute.value.fullPath).toBe(
      "/rules?rule=unknown_entity",
    );
    expect(navigate).not.toHaveBeenCalled();
  });

  it("opens on Overview at the panel itself", async () => {
    const { router } = await panel("/spook");

    expect(router.currentRoute.value.path).toBe("/");
  });

  it("puts every page it goes to in the main window's URL", async () => {
    const { router, navigate, url } = await panel("/spook");

    await router.push({ path: "/rules", query: { filter: "attention" } });
    expect(url()).toBe("/spook/rules?filter=attention");

    await router.push("/");
    expect(url()).toBe("/spook");
    expect(navigate).toHaveBeenCalledTimes(2);
    expect(navigate).toHaveBeenLastCalledWith(
      "/spook",
      expect.objectContaining({ replace: false }),
    );
  });

  it("follows back and forward", async () => {
    const { router, navigate, back, forward } = await panel("/spook");
    await router.push("/rules");
    await router.push("/xray");

    back();
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/rules");

    back();
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/");

    forward();
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/rules");

    // Following is not a step of its own.
    expect(navigate).toHaveBeenCalledTimes(2);
  });

  it("stays where it is when the main window leaves the panel", async () => {
    const { router, leave } = await panel("/spook/repairs");

    leave("/config/integrations");
    await flushPromises();

    expect(router.currentRoute.value.path).toBe("/repairs");
  });

  it("links with the panel's address, for a new tab", async () => {
    const { router } = await panel("/spook");

    expect(router.resolve("/rules").href).toBe("/spook/rules");
  });

  it("stops following once it is told to", async () => {
    const { router, back, stop } = await panel("/spook");
    await router.push("/rules");
    stop();

    back();
    await flushPromises();

    expect(router.currentRoute.value.path).toBe("/rules");
  });
});

describe("the way back to Spook in Devices and services", () => {
  const DASHBOARD = "/config/integrations/dashboard";
  const INTEGRATION = "/config/integrations/integration/spook";

  /** The panel, opened from a page, after the pages before that one. */
  const openedFrom = async (...pages: string[]) => {
    const main = homeAssistant(pages[0]);
    for (const path of [...pages.slice(1), "/spook"]) {
      main.navigate(path);
    }
    const { history, follow } = createHomeAssistantHistory(
      main.mainWindow,
      "/spook",
    );
    const router = createRouter({ history, routes });
    follow(router);
    await router.push(history.location);
    return { ...main, router };
  };

  it("does not go round with the back arrow of Home Assistant", async () => {
    const { mainWindow, router, back, arrow, url } = await openedFrom(
      DASHBOARD,
      INTEGRATION,
    );
    await router.push("/rules");
    await router.replace("/rules?rule=x");
    await router.push("/repairs");
    await router.push("/xray");
    back();
    await flushPromises();

    leavePanel(mainWindow, INTEGRATION);
    expect(url()).toBe(INTEGRATION);

    arrow(DASHBOARD);
    expect(url()).toBe(DASHBOARD);
  });

  it("takes the place of every page of the panel, opened from elsewhere", async () => {
    const { mainWindow, router, arrow, url } = await openedFrom("/lovelace");
    await router.push("/rules");
    await router.push("/xray");

    leavePanel(mainWindow, INTEGRATION);
    await flushPromises();
    expect(url()).toBe(INTEGRATION);

    arrow(DASHBOARD);
    expect(url()).toBe("/lovelace");
  });
});

describe("X-ray's own address, behind its door in the sidebar", () => {
  const xray = (start: string) => panel(start, "/xray", "/xray");

  it("opens on X-ray at the item itself", async () => {
    const { router, navigate } = await xray("/xray");

    expect(router.currentRoute.value.path).toBe("/xray");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("opens inside a room, like after a reload", async () => {
    const { router } = await xray("/xray/area/kitchen");

    expect(router.currentRoute.value.path).toBe("/xray/area/kitchen");
  });

  it("has the same address in the main window as in the panel", async () => {
    const { router, url } = await xray("/xray");

    await router.push("/xray/area/kitchen");
    expect(url()).toBe("/xray/area/kitchen");

    await router.push("/xray");
    expect(url()).toBe("/xray");
  });

  it("links with X-ray's address, for a new tab", async () => {
    const { router } = await xray("/xray");

    expect(router.resolve("/xray/area/kitchen").href).toBe(
      "/xray/area/kitchen",
    );
  });

  it("never puts a page of Spook's panel in X-ray's address", async () => {
    const { router, navigate } = await xray("/xray");

    await router.push("/rules");

    expect(navigate).not.toHaveBeenCalled();
  });
});

describe("an old link to X-ray's own address, with its item off", () => {
  /** The main window at an address, with what Home Assistant navigates. */
  const at = (pathname: string, search = "", hash = "") => {
    const navigate = vi.fn();
    const mainWindow = {
      location: { pathname, search, hash },
      customPanel: { navigate },
    } as unknown as MainWindow;
    return { mainWindow, navigate };
  };

  it("goes on to X-ray in Spook's panel, in place of the old one", () => {
    const { mainWindow, navigate } = at("/xray/area/kitchen", "?lens=problems");

    forwardOldLink(mainWindow, "/xray", "/spook");

    expect(navigate).toHaveBeenCalledExactlyOnceWith(
      "/spook/xray/area/kitchen?lens=problems",
      { replace: true },
    );
  });

  it("keeps the path, the query and the hash as they were, encoded", () => {
    const { mainWindow, navigate } = at(
      "/xray/area/living%20room%2Fnorth",
      "?lens=problems&repair=spook.a%2Fb%20c&view=picture",
      "#outside",
    );

    forwardOldLink(mainWindow, "/xray", "/spook");

    expect(navigate).toHaveBeenCalledExactlyOnceWith(
      "/spook/xray/area/living%20room%2Fnorth?lens=problems&repair=spook.a%2Fb%20c&view=picture#outside",
      { replace: true },
    );
  });

  it("goes to X-ray itself from X-ray's own address", () => {
    const { mainWindow, navigate } = at("/xray");

    forwardOldLink(mainWindow, "/xray", "/spook");

    expect(navigate).toHaveBeenCalledExactlyOnceWith("/spook/xray", {
      replace: true,
    });
  });

  it("never goes on from Spook's own panel: nothing can go round", () => {
    const { mainWindow, navigate } = at("/spook/xray/area/kitchen");

    forwardOldLink(mainWindow, "/xray", "/spook");

    expect(navigate).not.toHaveBeenCalled();
  });

  it("does nothing without Home Assistant around it", () => {
    expect(() =>
      forwardOldLink(
        {
          location: { pathname: "/xray", search: "", hash: "" },
        } as unknown as MainWindow,
        "/xray",
        "/spook",
      ),
    ).not.toThrow();
  });
});
