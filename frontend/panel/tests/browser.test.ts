import {
  BROWSER_DASHBOARD_COOKIE,
  readBrowserDashboard,
} from "@spook/shared/browser-dashboard";
import type { HassPanel } from "@spook/shared/hass";
import { flushPromises } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dashboardChoices } from "../src/browser-dashboard";
import { homeAssistant, mountPanel, previewFeature } from "./home-assistant";

const panel = (
  url_path: string,
  title: string | null,
  component_name = "lovelace",
  config: unknown = null,
): HassPanel => ({
  url_path,
  title,
  component_name,
  config,
  icon: null,
  require_admin: false,
  show_in_sidebar: true,
});

/** The pages of a home: Home Assistant's own, two made, and others. */
const PANELS: Record<string, HassPanel> = {
  home: panel("home", "home", "home"),
  energy: panel("energy", "energy", "energy"),
  map: panel("map", "map", "map"),
  config: panel("config", "config", "config"),
  "dashboard-wall": panel("dashboard-wall", "Wall tablet", "lovelace", {
    mode: "storage",
  }),
  "dashboard-attic": panel("dashboard-attic", "Attic", "lovelace", {
    mode: "storage",
  }),
  lovelace: panel("lovelace", "overview", "lovelace"),
};

/** Home Assistant's own names, translated; others are not. */
const localize = (key: string) =>
  ({ "panel.home": "Home", "panel.energy": "Energy" })[key] ?? "";

/** A Home Assistant with these pages, and the bundle switched on or off. */
const browserHomeAssistant = (bundle = true) => {
  const home = homeAssistant();
  home.state.labs = [
    previewFeature({ preview_feature: "dashboard_elements", enabled: bundle }),
  ];
  home.hass.panels = PANELS;
  return home;
};

const field = (wrapper: Awaited<ReturnType<typeof mountPanel>>["wrapper"]) =>
  wrapper.findComponent({ name: "Select" });

beforeEach(() => {
  document.cookie = `${BROWSER_DASHBOARD_COOKIE}=; Path=/; Max-Age=0`;
});

afterEach(() => {
  delete (document as { cookie?: string }).cookie;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("the dashboards to pick", () => {
  it("has Home Assistant's own first, then the ones made, by name", () => {
    expect(dashboardChoices(PANELS, localize)).toEqual([
      { path: "home", name: "Home" },
      { path: "energy", name: "Energy" },
      { path: "dashboard-attic", name: "Attic" },
      { path: "dashboard-wall", name: "Wall tablet" },
    ]);
  });

  it("leaves out a dashboard whose address the browser cannot keep", () => {
    // Home Assistant's API takes any address with a `-` in it for a
    // dashboard made in the UI.
    const panels = {
      "dashboard-wall": panel("dashboard-wall", "Wall tablet", "lovelace", {
        mode: "storage",
      }),
      "dash.board-1": panel("dash.board-1", "Dotted", "lovelace", {
        mode: "storage",
      }),
      "my dash-2": panel("my dash-2", "Spaced", "lovelace", {
        mode: "storage",
      }),
      "dash;board-3": panel("dash;board-3", "Semicolon", "lovelace", {
        mode: "storage",
      }),
    };

    expect(dashboardChoices(panels, localize)).toEqual([
      { path: "dashboard-wall", name: "Wall tablet" },
    ]);
  });

  it("has the legacy Overview only while it has a configuration", () => {
    const panels = {
      lovelace: panel("lovelace", "overview", "lovelace", { mode: "yaml" }),
    };

    expect(dashboardChoices(panels, localize)).toEqual([
      { path: "lovelace", name: "overview" },
    ]);
  });
});

describe("the This browser page", () => {
  it("has a tab of its own", async () => {
    const { hass } = browserHomeAssistant();

    const { wrapper } = await mountPanel(hass, "/browser");

    expect(wrapper.find("[data-opens-on]").exists()).toBe(true);
    expect(wrapper.text()).toContain(
      "<component.spook.config_panel.shell.tabs.browser>",
    );
  });

  it("offers the dashboards, and the default of Home Assistant until one is picked", async () => {
    const { hass } = browserHomeAssistant();

    const { wrapper } = await mountPanel(hass, "/browser");

    const select = field(wrapper);
    expect(select.props("modelValue")).toBeUndefined();
    expect(
      (select.props("items") as { value: string }[]).map((item) => item.value),
    ).toEqual(["home", "energy", "dashboard-attic", "dashboard-wall"]);
    expect(wrapper.find("[data-clear]").attributes("disabled")).toBeDefined();
  });

  it("saves a pick in this browser, and shows it", async () => {
    const { hass, callWS } = browserHomeAssistant();
    const { wrapper } = await mountPanel(hass, "/browser");
    const sent = callWS.mock.calls.length;

    field(wrapper).vm.$emit("update:modelValue", "dashboard-wall");
    await flushPromises();

    expect(readBrowserDashboard(document)).toBe("dashboard-wall");
    expect(field(wrapper).props("modelValue")).toBe("dashboard-wall");
    // Nothing of it goes to Home Assistant.
    expect(callWS.mock.calls.length).toBe(sent);
  });

  it("forgets the pick, back to the default of Home Assistant", async () => {
    document.cookie = `${BROWSER_DASHBOARD_COOKIE}=dashboard-wall; Path=/`;
    const { hass } = browserHomeAssistant();
    const { wrapper } = await mountPanel(hass, "/browser");
    expect(field(wrapper).props("modelValue")).toBe("dashboard-wall");

    await wrapper.find("[data-clear]").trigger("click");

    expect(readBrowserDashboard(document)).toBeUndefined();
    expect(field(wrapper).props("modelValue")).toBeUndefined();
  });

  it("says when the dashboard it opens on is gone", async () => {
    document.cookie = `${BROWSER_DASHBOARD_COOKIE}=dashboard-gone; Path=/`;
    const { hass } = browserHomeAssistant();

    const { wrapper } = await mountPanel(hass, "/browser");

    expect(wrapper.find("[data-gone]").exists()).toBe(true);
    // Still in the field, under its address, so it shows what is saved.
    const items = field(wrapper).props("items") as { value: string }[];
    expect(items[items.length - 1]).toEqual({
      label: "dashboard-gone",
      value: "dashboard-gone",
    });
  });

  it("says it needs the bundle while Spook on your dashboards is off", async () => {
    const { hass } = browserHomeAssistant(false);

    const { wrapper, router } = await mountPanel(hass, "/browser");

    const warning = wrapper.find("[data-bundle-off]");
    expect(warning.exists()).toBe(true);
    // Only where it goes: the Settings page has its own tests.
    const push = vi.spyOn(router, "push").mockResolvedValue(undefined);
    await warning.find("[data-open-settings]").trigger("click");

    expect(push).toHaveBeenCalledExactlyOnceWith("/settings");
  });

  it("says nothing about the bundle while it is on", async () => {
    const { hass } = browserHomeAssistant(true);

    const { wrapper } = await mountPanel(hass, "/browser");

    expect(wrapper.find("[data-bundle-off]").exists()).toBe(false);
    expect(wrapper.find("[data-gone]").exists()).toBe(false);
  });

  it("says so when this browser does not keep it", async () => {
    const { hass } = browserHomeAssistant();
    const { wrapper } = await mountPanel(hass, "/browser");
    // Cookies switched off: the browser takes it, and keeps nothing.
    Object.defineProperty(document, "cookie", {
      configurable: true,
      get: () => "",
      set: () => {},
    });

    field(wrapper).vm.$emit("update:modelValue", "dashboard-wall");
    await flushPromises();

    expect(document.body.textContent).toContain(
      "<component.spook.config_panel.browser_page.refused>",
    );
    expect(field(wrapper).props("modelValue")).toBeUndefined();
  });

  it("says so when the window around the panel is not Home Assistant's", async () => {
    const { hass } = browserHomeAssistant();
    const { wrapper } = await mountPanel(hass, "/browser");
    // Another origin: the browser refuses to tell its address.
    vi.spyOn(window, "parent", "get").mockReturnValue({
      get location(): Location {
        throw new DOMException("Blocked a frame", "SecurityError");
      },
    } as unknown as Window);

    field(wrapper).vm.$emit("update:modelValue", "dashboard-wall");
    await flushPromises();

    expect(document.body.textContent).toContain(
      "<component.spook.config_panel.browser_page.refused>",
    );
    expect(readBrowserDashboard(document)).toBeUndefined();
    expect(field(wrapper).props("modelValue")).toBeUndefined();
  });
});
