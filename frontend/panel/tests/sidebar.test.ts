import type { HassPanel } from "@spook/shared/hass";
import {
  enableAutoUnmount,
  flushPromises,
  type VueWrapper,
} from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeHass } from "../../shared/tests/fake-hass";
import { RETRY_AFTER } from "../src/composables/rules";
import {
  isIcon,
  normalizePath,
  shortcutTargets,
  sidebarItems,
} from "../src/sidebar";
import {
  homeAssistant,
  homeAssistantIcons,
  mountPanel,
} from "./home-assistant";

beforeEach(() => {
  homeAssistantIcons();
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (window as { customIcons?: unknown }).customIcons;
});
enableAutoUnmount(afterEach);

const panel = (
  urlPath: string,
  overrides: Partial<HassPanel> = {},
): HassPanel => ({
  component_name: urlPath,
  icon: `mdi:${urlPath}`,
  title: urlPath,
  url_path: urlPath,
  require_admin: false,
  show_in_sidebar: true,
  ...overrides,
});

/** The panels of a fresh Home Assistant, more or less, and a shortcut. */
const PANELS: Record<string, HassPanel> = {
  config: panel("config", { require_admin: true }),
  profile: panel("profile", { title: null, icon: null }),
  notfound: panel("notfound", { title: null, icon: null }),
  _my_redirect: panel("_my_redirect", { component_name: "my", title: null }),
  // The page of an app, on a Supervisor install: internal, without the
  // underscore.
  app: panel("app", { title: null, icon: null }),
  history: panel("history", { icon: "mdi:chart-box" }),
  lovelace: panel("lovelace", { title: null, icon: null }),
  map: panel("map", { component_name: "lovelace", title: "Map" }),
  marketplace: panel("marketplace", {
    require_admin: true,
    show_in_sidebar: false,
  }),
  "config/tools": panel("config/tools", {
    component_name: "spook-shortcut",
    title: "Tools",
  }),
  // X-ray's address with its item off: it only sends an old link on.
  xray: panel("xray", {
    component_name: "custom",
    title: "X-ray",
    icon: "spook:xray",
    require_admin: true,
    show_in_sidebar: false,
    config: { page: "xray", forward: "/spook" },
  }),
};

/** Home Assistant's own names for its panels, like the frontend has them. */
const PANEL_NAMES: Record<string, string> = {
  "panel.history": "History",
  "panel.config": "Settings",
};

const withPanels = (hass: ReturnType<typeof homeAssistant>["hass"]) => {
  hass.panels = structuredClone(PANELS);
  hass.localize = ((key: string, values?: Record<string, unknown>) =>
    PANEL_NAMES[key] ??
    (key.startsWith("panel.")
      ? ""
      : values
        ? `<${key} ${JSON.stringify(values)}>`
        : `<${key}>`)) as typeof hass.localize;
  return hass;
};

/** Where the dialogs end up: outside the page, like in Home Assistant. */
const inDialog = <Found extends Element = HTMLElement>(selector: string) =>
  document.body.querySelector<Found>(selector);

/** Types into a field of a dialog, the way somebody does. */
const type = async (selector: string, value: string) => {
  const found = inDialog(selector)!;
  const input =
    found instanceof HTMLInputElement ? found : found.querySelector("input")!;
  input.value = value;
  input.dispatchEvent(new Event("input"));
  await flushPromises();
};

const press = async (selector: string) => {
  inDialog<HTMLButtonElement>(selector)!.click();
  await flushPromises();
};

describe("which sidebar items can be edited", () => {
  const hass = withPanels(homeAssistant().hass);

  it("leaves out what the sidebar draws by itself, the internal ones, and X-ray's old address", () => {
    expect(sidebarItems(hass).map((item) => item.urlPath)).toEqual([
      "history",
      "lovelace",
      "map",
      "marketplace",
    ]);
  });

  it("names them the way the sidebar does", () => {
    const names = Object.fromEntries(
      sidebarItems(hass).map((item) => [item.urlPath, item.name]),
    );

    expect(names).toEqual({
      // A key Home Assistant translates.
      history: "History",
      // A name of its own.
      map: "Map",
      // Named by the frontend itself.
      marketplace: "Marketplace",
      // No title at all: by its path, so it is still on the page.
      lovelace: "lovelace",
    });
  });

  it("says what is hidden, and what is for administrators", () => {
    const marketplace = sidebarItems(hass).find(
      (item) => item.urlPath === "marketplace",
    );

    expect(marketplace).toMatchObject({ shown: false, requireAdmin: true });
  });
});

describe("the ready-made pages", () => {
  it("offers the apps only where Home Assistant has them", () => {
    const keys = (panels: Record<string, HassPanel>) =>
      shortcutTargets(fakeHass({ panels })).map((target) => target.key);

    expect(keys({})).not.toContain("apps");
    expect(keys({ app: panel("app") })).toContain("apps");
  });

  it("goes to pages inside Settings, never one of its own", () => {
    for (const target of shortcutTargets(
      fakeHass({ panels: { app: panel("app") } }),
    )) {
      expect(target.path).toMatch(/^config\/[a-z/-]+$/);
      expect(isIcon(target.icon)).toBe(true);
    }
  });
});

describe("a path the way somebody pastes it", () => {
  it.each([
    ["/config/tools", "config/tools"],
    ["  /config/tools/ ", "config/tools"],
    ["config/logs", "config/logs"],
  ])("%j is %j", (typed, normalized) => {
    expect(normalizePath(typed)).toBe(normalized);
  });

  it.each([
    ["mdi:hammer", true],
    ["hammer", false],
    ["mdi:", false],
    ["mdi: hammer", false],
  ])("%j is an icon: %j", (icon, expected) => {
    expect(isIcon(icon)).toBe(expected);
  });
});

describe("the sidebar page", () => {
  it("lists the shortcuts, and the items to edit", async () => {
    const { hass, state } = homeAssistant();
    state.shortcuts = [
      {
        shortcut_id: "one",
        title: "Logs",
        icon: "mdi:math-log",
        path: "config/logs",
        require_admin: true,
        registered: false,
      },
    ];
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");

    const shortcut = wrapper.find('[data-shortcut="one"]');
    expect(shortcut.find("[data-name]").text()).toBe("Logs");
    expect(shortcut.find("[data-detail]").text()).toBe("/config/logs");
    expect(shortcut.find("[data-admin]").exists()).toBe(true);
    expect(shortcut.find("[data-not-in-sidebar]").exists()).toBe(true);

    const items = wrapper.findAll("[data-items] [data-item]");
    expect(items.map((item) => item.attributes("data-item"))).toEqual([
      "history",
      "lovelace",
      "map",
      "marketplace",
    ]);
    expect(
      wrapper
        .find('[data-items] [data-item="marketplace"] [data-hidden]')
        .exists(),
    ).toBe(true);
  });

  it("draws each icon, with its name in a tooltip", async () => {
    const { hass, state } = homeAssistant();
    state.shortcuts = [
      {
        shortcut_id: "one",
        title: "Logs",
        icon: "mdi:math-log",
        path: "config/logs",
        require_admin: true,
        registered: true,
      },
    ];
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");
    await flushPromises();

    const icon = wrapper.find('[data-shortcut="one"] [data-icon]');
    expect(icon.attributes("title")).toBe("mdi:math-log");
    expect(icon.find("svg path").attributes("d")).toBe("M4");
    expect(icon.text()).toBe("");

    const history = wrapper.find('[data-item="history"] [data-icon]');
    expect(history.find("svg path").attributes("d")).toBe("M1");
  });

  it("shows a placeholder for an icon it cannot draw, or none", async () => {
    const { hass } = homeAssistant();
    const panels = withPanels(hass);
    panels.panels.map = { ...panels.panels.map!, icon: "nope:map" };
    const { wrapper } = await mountPanel(panels, "/sidebar");
    await flushPromises();

    for (const item of ["map", "lovelace"]) {
      const icon = wrapper.find(`[data-item="${item}"] [data-icon]`);
      expect(icon.find("[data-icon-placeholder]").exists()).toBe(true);
      expect(icon.find("svg[data-icon-drawing]").exists()).toBe(false);
      expect(icon.text()).toBe("");
    }
  });

  it("says an item is hidden with a labelled eye, not a word on a badge", async () => {
    const { hass } = homeAssistant();
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");

    const hidden = wrapper.find('[data-item="marketplace"] [data-hidden]');
    expect(hidden.attributes("role")).toBe("img");
    expect(hidden.attributes("aria-label")).toBe(
      "<component.spook.config_panel.sidebar_page.hidden>",
    );
    expect(hidden.attributes("title")).toBe(
      "<component.spook.config_panel.sidebar_page.hidden>",
    );
    expect(hidden.text()).toBe("");
    expect(wrapper.find('[data-item="marketplace"]').text()).not.toContain(
      "sidebar_page.hidden",
    );
    expect(
      wrapper.find('[data-item="marketplace"] [data-name]').classes(),
    ).toContain("text-dimmed");
    expect(wrapper.find('[data-item="history"] [data-hidden]').exists()).toBe(
      false,
    );
  });

  it("picks an icon by searching for it, Spook's first", async () => {
    const { hass } = homeAssistant();
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");

    await wrapper.find('[data-item="history"] [data-edit]').trigger("click");
    await flushPromises();
    const picker = wrapper.findComponent({ name: "IconPicker" });
    const menu = picker.findComponent({ name: "InputMenu" });
    await menu.vm.$emit("update:open", true);
    await flushPromises();

    await type("[data-item-form] [data-icon-field]", "ghost");
    expect(menu.props("items")).toEqual([
      "spook:ghost",
      "spook:vacuum-ghost",
      "mdi:ghost",
    ]);

    await type("[data-item-form] [data-icon-field]", "cleaning");
    expect(menu.props("items")).toEqual([
      "spook:vacuum-ghost",
      "mdi:robot-vacuum",
    ]);
  });

  it("lists every icon when the picker opens on the one it has", async () => {
    const { hass } = homeAssistant();
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");

    await wrapper.find('[data-item="history"] [data-edit]').trigger("click");
    await flushPromises();
    const menu = wrapper
      .findComponent({ name: "IconPicker" })
      .findComponent({ name: "InputMenu" });
    await menu.vm.$emit("update:open", true);
    await flushPromises();

    expect(menu.props("items")).toHaveLength(8);
    expect((menu.props("items") as string[])[0]).toBe("spook:ghost");
  });

  it("takes an icon that is in no list", async () => {
    const { hass, callWS } = homeAssistant();
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");

    await wrapper.find('[data-item="history"] [data-edit]').trigger("click");
    await flushPromises();
    await type("[data-item-form] [data-icon-field]", "phu:hue-go");
    await flushPromises();

    // Drawn too, by the set that has it.
    const picker = inDialog("[data-item-form]")!;
    expect(picker.querySelector("svg[data-icon-drawing] path")).not.toBeNull();

    await press("[data-save]");
    expect(callWS).toHaveBeenCalledWith({
      type: "frontend/update_panel",
      url_path: "history",
      icon: "phu:hue-go",
    });
  });

  it("renames an item, and sends only that", async () => {
    const { hass, callWS } = homeAssistant();
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");

    await wrapper.find('[data-item="history"] [data-edit]').trigger("click");
    await flushPromises();
    await type("[data-item-form] [data-name-field]", "Graphs");
    await press("[data-save]");

    expect(callWS).toHaveBeenCalledWith({
      type: "frontend/update_panel",
      url_path: "history",
      title: "Graphs",
    });
    await vi.waitFor(() => expect(inDialog("[data-item-form]")).toBeNull());
  });

  it("renames an item whose icon a new one could not be", async () => {
    const { hass, callWS } = homeAssistant();
    const panels = withPanels(hass);
    // An integration registered it like this, without a set.
    panels.panels.history = { ...panels.panels.history!, icon: "legacy-bell" };
    const { wrapper } = await mountPanel(panels, "/sidebar");

    await wrapper.find('[data-item="history"] [data-edit]').trigger("click");
    await flushPromises();
    await type("[data-item-form] [data-name-field]", "Doorbell");

    expect(inDialog<HTMLButtonElement>("[data-save]")!.disabled).toBe(false);
    await press("[data-save]");

    expect(callWS).toHaveBeenCalledWith({
      type: "frontend/update_panel",
      url_path: "history",
      title: "Doorbell",
    });
  });

  it("still holds a new icon to what Home Assistant takes", async () => {
    const { hass, callWS } = homeAssistant();
    const panels = withPanels(hass);
    panels.panels.history = { ...panels.panels.history!, icon: "legacy-bell" };
    const { wrapper } = await mountPanel(panels, "/sidebar");

    await wrapper.find('[data-item="history"] [data-edit]').trigger("click");
    await flushPromises();
    await type("[data-item-form] [data-icon-field]", "other-bell");

    expect(inDialog<HTMLButtonElement>("[data-save]")!.disabled).toBe(true);
    inDialog("[data-item-form]")!.dispatchEvent(new Event("submit"));
    await flushPromises();
    expect(callWS).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "frontend/update_panel" }),
    );
  });

  it("names the item each edit button is for, for a screen reader", async () => {
    const { hass, state } = homeAssistant();
    state.shortcuts = [
      {
        shortcut_id: "one",
        title: "Logs",
        icon: "mdi:math-log",
        path: "config/logs",
        require_admin: false,
        registered: true,
      },
      {
        shortcut_id: "two",
        title: "Tools",
        icon: "mdi:hammer",
        path: "config/tools",
        require_admin: false,
        registered: true,
      },
    ];
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");

    const label = (selector: string) =>
      wrapper.find(`${selector} [data-edit]`).attributes("aria-label");
    expect(label('[data-shortcut="one"]')).toBe(
      '<component.spook.config_panel.sidebar_page.shortcuts.edit_label {"name":"Logs"}>',
    );
    expect(label('[data-shortcut="two"]')).toBe(
      '<component.spook.config_panel.sidebar_page.shortcuts.edit_label {"name":"Tools"}>',
    );
    expect(label('[data-item="history"]')).toBe(
      '<component.spook.config_panel.sidebar_page.items.edit_title {"name":"History"}>',
    );
  });

  it("takes nothing in while a save is on its way", async () => {
    const { hass, callWS } = homeAssistant();
    const answer = callWS.getMockImplementation()!;
    let release!: () => void;
    callWS.mockImplementation(async (message: Record<string, unknown>) => {
      if (message.type === "frontend/update_panel") {
        await new Promise<void>((resolve) => (release = resolve));
      }
      return answer(message);
    });
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");

    await wrapper.find('[data-item="history"] [data-edit]').trigger("click");
    await flushPromises();
    await type("[data-item-form] [data-name-field]", "Graphs");
    await press("[data-save]");

    // Whatever is typed now would never be sent: the dialog closes once
    // Home Assistant answers.
    const field = (selector: string) => {
      const found = inDialog(selector)!;
      return found instanceof HTMLInputElement ||
        found instanceof HTMLButtonElement
        ? found
        : found.querySelector("input")!;
    };
    expect(field("[data-item-form] [data-name-field]").disabled).toBe(true);
    expect(field("[data-item-form] [data-icon-field]").disabled).toBe(true);
    expect(field("[data-item-form] [data-shown-field]").disabled).toBe(true);
    expect(field("[data-item-form] [data-admin-field]").disabled).toBe(true);

    // Enter in a field sends the form again, past the waiting button.
    inDialog("[data-item-form]")!.dispatchEvent(new Event("submit"));
    await flushPromises();
    release();
    await flushPromises();

    expect(
      callWS.mock.calls.filter(
        ([message]) => message.type === "frontend/update_panel",
      ),
    ).toHaveLength(1);
    await vi.waitFor(() => expect(inDialog("[data-item-form]")).toBeNull());
  });

  it("leaves a name with spaces around it alone, when only the rest changed", async () => {
    const { hass, callWS } = homeAssistant();
    const panels = withPanels(hass);
    panels.panels.history = { ...panels.panels.history!, title: " Graphs " };
    const { wrapper } = await mountPanel(panels, "/sidebar");

    await wrapper.find('[data-item="history"] [data-edit]').trigger("click");
    await flushPromises();
    await press("[data-item-form] [data-admin-field]");
    await press("[data-save]");

    expect(callWS).toHaveBeenCalledWith({
      type: "frontend/update_panel",
      url_path: "history",
      require_admin: true,
    });
  });

  it("keeps what is typed when Home Assistant sends a new hass", async () => {
    const { hass } = homeAssistant();
    const { wrapper, hassRef } = await mountPanel(withPanels(hass), "/sidebar");

    await wrapper.find('[data-item="history"] [data-edit]').trigger("click");
    await flushPromises();
    await type("[data-item-form] [data-name-field]", "Graphs");

    // A light somewhere turns on: a new hass, with the same panels.
    hassRef.value = { ...hassRef.value, panels: structuredClone(PANELS) };
    await flushPromises();

    const field = inDialog("[data-item-form] [data-name-field]")!;
    const input =
      field instanceof HTMLInputElement ? field : field.querySelector("input")!;
    expect(input.value).toBe("Graphs");
  });

  it("sends only what was changed here, over a change made elsewhere", async () => {
    const { hass, callWS } = homeAssistant();
    const { wrapper, hassRef } = await mountPanel(withPanels(hass), "/sidebar");

    await wrapper.find('[data-item="history"] [data-edit]').trigger("click");
    await flushPromises();
    await type("[data-item-form] [data-name-field]", "Graphs");

    // Another administrator changes the icon and makes it admin only,
    // while this dialog is open.
    const panels = structuredClone(PANELS);
    panels.history = {
      ...panels.history!,
      icon: "mdi:chart-line",
      require_admin: true,
    };
    hassRef.value = { ...hassRef.value, panels };
    await flushPromises();
    await press("[data-save]");

    expect(callWS).toHaveBeenCalledWith({
      type: "frontend/update_panel",
      url_path: "history",
      title: "Graphs",
    });
  });

  it("shows a shortcut made elsewhere, once Home Assistant sends its panel", async () => {
    const { hass, state } = homeAssistant();
    const { wrapper, hassRef } = await mountPanel(withPanels(hass), "/sidebar");
    expect(wrapper.find("[data-no-shortcuts]").exists()).toBe(true);

    // An assistant adds one: Spook has it, and Home Assistant a new panel.
    state.shortcuts = [
      {
        shortcut_id: "one",
        title: "Logs",
        icon: "mdi:math-log",
        path: "config/logs",
        require_admin: true,
        registered: true,
      },
    ];
    hassRef.value = {
      ...hassRef.value,
      panels: {
        ...structuredClone(PANELS),
        "config/logs": panel("config/logs", {
          component_name: "spook-shortcut",
          title: "Logs",
        }),
      },
    };
    await flushPromises();

    expect(wrapper.find('[data-shortcut="one"]').exists()).toBe(true);
  });

  it("keeps the Marketplace's name, and changes the rest", async () => {
    const { hass, callWS } = homeAssistant();
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");

    await wrapper
      .find('[data-item="marketplace"] [data-edit]')
      .trigger("click");
    await flushPromises();

    const field = inDialog("[data-item-form] [data-name-field]")!;
    const input =
      field instanceof HTMLInputElement ? field : field.querySelector("input")!;
    expect(input.disabled).toBe(true);
    expect(inDialog("[data-item-form]")!.textContent).toContain(
      "sidebar_page.items.name_fixed>",
    );

    await type("[data-item-form] [data-icon-field]", "mdi:shopping");
    await press("[data-save]");

    expect(callWS).toHaveBeenCalledWith({
      type: "frontend/update_panel",
      url_path: "marketplace",
      icon: "mdi:shopping",
    });
  });

  it("gives an item its own name back with an empty field", async () => {
    const { hass, callWS } = homeAssistant();
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");

    await wrapper.find('[data-item="history"] [data-edit]').trigger("click");
    await flushPromises();
    await type("[data-item-form] [data-name-field]", " ");
    await type("[data-item-form] [data-icon-field]", "");
    await press("[data-save]");

    expect(callWS).toHaveBeenCalledWith({
      type: "frontend/update_panel",
      url_path: "history",
      title: null,
      icon: null,
    });
  });

  it("puts all of an item back with one button", async () => {
    const { hass, callWS } = homeAssistant();
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");

    await wrapper.find('[data-item="map"] [data-edit]').trigger("click");
    await flushPromises();
    await press("[data-reset]");

    expect(callWS).toHaveBeenCalledWith({
      type: "frontend/update_panel",
      url_path: "map",
      title: null,
      icon: null,
      require_admin: null,
      show_in_sidebar: null,
    });
  });

  it("keeps the dialog open when Home Assistant refuses", async () => {
    const { hass, state, callWS } = homeAssistant();
    state.refuseUpdatePanel = { code: "not_found", message: "Panel not found" };
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");

    await wrapper.find('[data-item="map"] [data-edit]').trigger("click");
    await flushPromises();
    await type("[data-item-form] [data-name-field]", "Where");
    await press("[data-save]");

    expect(callWS).toHaveBeenCalledWith(
      expect.objectContaining({ type: "frontend/update_panel" }),
    );
    expect(inDialog("[data-item-form]")).not.toBeNull();
  });

  it("adds a shortcut to a ready-made page", async () => {
    const { hass, callWS } = homeAssistant();
    // Free, the way Home Assistant has it before the shortcut is made.
    const panels = withPanels(hass);
    delete panels.panels["config/tools"];
    const { wrapper } = await mountPanel(panels, "/sidebar");

    await wrapper.find("[data-add]").trigger("click");
    await flushPromises();
    await press('[data-target="tools"]');
    await press("[data-save]");

    expect(callWS).toHaveBeenCalledWith({
      type: "spook/sidebar_shortcuts/create",
      title: "<component.spook.config_panel.sidebar_page.targets.tools>",
      icon: "mdi:hammer",
      path: "config/tools",
      require_admin: true,
    });
    await vi.waitFor(() =>
      expect(wrapper.find('[data-item="config/tools"]').exists()).toBe(true),
    );
  });

  it("adds a shortcut once, also with Enter while the save is on its way", async () => {
    const { hass, callWS } = homeAssistant();
    const panels = withPanels(hass);
    delete panels.panels["config/tools"];
    const answer = callWS.getMockImplementation()!;
    let release!: () => void;
    callWS.mockImplementation(async (message: Record<string, unknown>) => {
      if (message.type === "spook/sidebar_shortcuts/create") {
        await new Promise<void>((resolve) => (release = resolve));
      }
      return answer(message);
    });
    const { wrapper } = await mountPanel(panels, "/sidebar");

    await wrapper.find("[data-add]").trigger("click");
    await flushPromises();
    await press('[data-target="tools"]');
    await press("[data-save]");

    // Enter in a field sends the form again, past the waiting button. A
    // second create would be refused as taken, by the first.
    inDialog("[data-shortcut-form]")!.dispatchEvent(new Event("submit"));
    await flushPromises();
    release();
    await flushPromises();

    expect(
      callWS.mock.calls.filter(
        ([message]) => message.type === "spook/sidebar_shortcuts/create",
      ),
    ).toHaveLength(1);
    await vi.waitFor(() => expect(inDialog("[data-shortcut-form]")).toBeNull());
  });

  it("says why it refused a path, under the field, until it changes", async () => {
    const { hass, state } = homeAssistant();
    state.refuseShortcutChange = { code: "one_part", message: "one_part" };
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");

    await wrapper.find("[data-add]").trigger("click");
    await flushPromises();
    await type("[data-shortcut-form] [data-path-field]", "/history");
    await type("[data-shortcut-form] [data-name-field]", "History");
    await type("[data-shortcut-form] [data-icon-field]", "mdi:chart-box");
    await press("[data-save]");

    const help = () => inDialog("[data-path-help]")!.textContent!.trim();
    expect(help()).toBe(
      "<component.spook.config_panel.sidebar_page.shortcuts.problems.one_part>",
    );

    await type("[data-shortcut-form] [data-path-field]", "/history/all");
    expect(help()).toBe(
      "<component.spook.config_panel.sidebar_page.shortcuts.path_help>",
    );
  });

  it("sends only what changed of a shortcut", async () => {
    const { hass, state, callWS } = homeAssistant();
    state.shortcuts = [
      {
        shortcut_id: "one",
        title: "Logs",
        icon: "mdi:math-log",
        path: "config/logs",
        require_admin: false,
        registered: true,
      },
    ];
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");

    await wrapper.find('[data-shortcut="one"] [data-edit]').trigger("click");
    await flushPromises();
    // Another administrator makes it admin only, while this dialog is open.
    state.shortcuts[0]!.require_admin = true;
    await type("[data-shortcut-form] [data-name-field]", "System log");
    await press("[data-save]");

    expect(callWS).toHaveBeenCalledWith({
      type: "spook/sidebar_shortcuts/update",
      shortcut_id: "one",
      title: "System log",
    });
    expect(state.shortcuts[0]!.require_admin).toBe(true);
  });

  it("sends nothing for a shortcut left as it was", async () => {
    const { hass, state, callWS } = homeAssistant();
    state.shortcuts = [
      {
        shortcut_id: "one",
        title: "Logs",
        icon: "mdi:math-log",
        path: "config/logs",
        require_admin: true,
        registered: true,
      },
    ];
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");

    await wrapper.find('[data-shortcut="one"] [data-edit]').trigger("click");
    await flushPromises();
    await press("[data-save]");

    expect(callWS).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "spook/sidebar_shortcuts/update" }),
    );
    expect(inDialog("[data-shortcut-form]")).toBeNull();
  });

  it("removes a shortcut", async () => {
    const { hass, state, callWS } = homeAssistant();
    state.shortcuts = [
      {
        shortcut_id: "one",
        title: "Logs",
        icon: "mdi:math-log",
        path: "config/logs",
        require_admin: true,
        registered: true,
      },
    ];
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");

    await wrapper.find('[data-shortcut="one"] [data-edit]').trigger("click");
    await flushPromises();
    await press("[data-remove]");

    expect(callWS).toHaveBeenCalledWith({
      type: "spook/sidebar_shortcuts/delete",
      shortcut_id: "one",
    });
    await vi.waitFor(() =>
      expect(wrapper.find('[data-shortcut="one"]').exists()).toBe(false),
    );
  });

  it("leaves a dialog opened since alone, when an earlier save answers", async () => {
    const { hass, callWS } = homeAssistant();
    const answer = callWS.getMockImplementation()!;
    let release!: () => void;
    callWS.mockImplementation(async (message: Record<string, unknown>) => {
      if (message.type === "frontend/update_panel") {
        await new Promise<void>((resolve) => (release = resolve));
      }
      return answer(message);
    });
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");

    await wrapper.find('[data-item="history"] [data-edit]').trigger("click");
    await flushPromises();
    await type("[data-item-form] [data-name-field]", "Graphs");
    await press("[data-save]");
    await press("[data-cancel]");

    // The same item again: a new dialog, with something new typed in it.
    await wrapper.find('[data-item="history"] [data-edit]').trigger("click");
    await flushPromises();
    await type("[data-item-form] [data-name-field]", "Charts");
    release();
    await flushPromises();

    expect(inDialog("[data-item-form]")).not.toBeNull();
  });

  it("sends a shortcut again once Spook is back", async () => {
    vi.useFakeTimers();
    const { hass, state, callWS } = homeAssistant();
    state.refuseShortcutChange = { code: "not_loaded", message: "Not loaded" };
    const panels = withPanels(hass);
    delete panels.panels["config/tools"];
    const { wrapper } = await mountPanel(panels, "/sidebar");

    await wrapper.find("[data-add]").trigger("click");
    await flushPromises();
    await press('[data-target="tools"]');
    // Toasts outlive a test, so it counts the ones that say it was refused.
    const refusals = () =>
      document.body.textContent!.split("sidebar_page.refused").length;
    const before = refusals();
    await press("[data-save]");

    expect(refusals()).toBe(before);
    expect(inDialog("[data-save]")).not.toBeNull();
    // What waits to be sent is what the fields show: they hold still.
    const name = inDialog("[data-shortcut-form] [data-name-field]")!;
    const input =
      name instanceof HTMLInputElement ? name : name.querySelector("input")!;
    expect(input.disabled).toBe(true);

    state.refuseShortcutChange = undefined;
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    const creates = callWS.mock.calls.filter(
      ([message]) => message.type === "spook/sidebar_shortcuts/create",
    );
    expect(creates).toHaveLength(2);
    expect(state.shortcuts).toHaveLength(1);
    expect(inDialog("[data-save]")).toBeNull();
    expect(wrapper.find("[data-shortcut]").exists()).toBe(true);
  });

  it("sends nothing again once the page is gone", async () => {
    vi.useFakeTimers();
    const { hass, callWS } = homeAssistant();
    const answer = callWS.getMockImplementation()!;
    let refuse!: () => void;
    callWS.mockImplementation(async (message: Record<string, unknown>) => {
      if (message.type === "spook/sidebar_shortcuts/create") {
        await new Promise<void>((resolve) => (refuse = resolve));
        throw { code: "not_loaded", message: "Not loaded" };
      }
      return answer(message);
    });
    const panels = withPanels(hass);
    delete panels.panels["config/tools"];
    const { wrapper } = await mountPanel(panels, "/sidebar");

    await wrapper.find("[data-add]").trigger("click");
    await flushPromises();
    await press('[data-target="tools"]');
    await press("[data-save]");
    wrapper.unmount();
    refuse();
    await flushPromises();
    await vi.advanceTimersByTimeAsync(RETRY_AFTER * 2);

    const creates = callWS.mock.calls.filter(
      ([message]) => message.type === "spook/sidebar_shortcuts/create",
    );
    expect(creates).toHaveLength(1);
  });

  it("removes a shortcut again once Spook is back, unless the dialog closed", async () => {
    vi.useFakeTimers();
    const { hass, state, callWS } = homeAssistant();
    state.shortcuts = [
      {
        shortcut_id: "one",
        title: "Logs",
        icon: "mdi:math-log",
        path: "config/logs",
        require_admin: true,
        registered: true,
      },
    ];
    state.refuseShortcutChange = { code: "not_loaded", message: "Not loaded" };
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");
    const deletes = () =>
      callWS.mock.calls.filter(
        ([message]) => message.type === "spook/sidebar_shortcuts/delete",
      );

    await wrapper.find('[data-shortcut="one"] [data-edit]').trigger("click");
    await flushPromises();
    await press("[data-remove]");
    await press("[data-cancel]");
    state.refuseShortcutChange = undefined;
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    expect(deletes()).toHaveLength(1);

    await wrapper.find('[data-shortcut="one"] [data-edit]').trigger("click");
    await flushPromises();
    state.refuseShortcutChange = { code: "not_loaded", message: "Not loaded" };
    await press("[data-remove]");
    state.refuseShortcutChange = undefined;
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(deletes()).toHaveLength(3);
    expect(wrapper.find('[data-shortcut="one"]').exists()).toBe(false);
  });

  it("lets go of a failed ask once a change of a shortcut is taken", async () => {
    const { hass, state } = homeAssistant();
    state.shortcuts = [
      {
        shortcut_id: "one",
        title: "Logs",
        icon: "mdi:math-log",
        path: "config/logs",
        require_admin: true,
        registered: true,
      },
    ];
    const { wrapper, hassRef } = await mountPanel(withPanels(hass), "/sidebar");

    // Asked again for new panels, and that ask fails.
    state.refuseShortcuts = { code: "unknown_error", message: "Broken" };
    hassRef.value = { ...hassRef.value, panels: structuredClone(PANELS) };
    await flushPromises();
    expect(wrapper.find("[data-problem]").exists()).toBe(true);

    await wrapper.find('[data-shortcut="one"] [data-edit]').trigger("click");
    await flushPromises();
    await press("[data-remove]");

    expect(wrapper.find("[data-problem]").exists()).toBe(false);
  });

  it("asks again while Spook is away, and edits items meanwhile", async () => {
    vi.useFakeTimers();
    const { hass, state } = homeAssistant();
    state.refuseShortcuts = { code: "not_loaded", message: "Not loaded" };
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");

    expect(wrapper.find("[data-problem]").exists()).toBe(true);
    expect(wrapper.find("[data-add]").attributes("disabled")).toBeDefined();
    expect(wrapper.findAll("[data-items] [data-item]")).toHaveLength(4);

    state.refuseShortcuts = undefined;
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(wrapper.find("[data-problem]").exists()).toBe(false);
    expect(wrapper.find("[data-no-shortcuts]").exists()).toBe(true);
  });
});

describe("the shortcuts of the stand-in Home Assistant", () => {
  it("never gives an ID twice, like the backend", async () => {
    const { state, callWS } = homeAssistant();
    state.shortcuts = [
      {
        shortcut_id: "shortcut-2",
        title: "Logs",
        icon: "mdi:math-log",
        path: "config/logs",
        require_admin: true,
        registered: true,
      },
    ];
    const create = (path: string) =>
      callWS({
        type: "spook/sidebar_shortcuts/create",
        title: path,
        icon: "mdi:link",
        path,
        require_admin: false,
      });

    await create("config/tools");
    await create("history");
    await callWS({
      type: "spook/sidebar_shortcuts/delete",
      shortcut_id: "shortcut-1",
    });
    await create("map");

    const ids = state.shortcuts.map((shortcut) => shortcut.shortcut_id);
    expect(ids).toEqual(["shortcut-2", "shortcut-3", "shortcut-4"]);
  });
});

describe("Spook's own items", () => {
  const settingUpdates = (callWS: ReturnType<typeof homeAssistant>["callWS"]) =>
    callWS.mock.calls
      .map(([message]) => message)
      .filter((message) => message.type === "spook/settings/update");
  const spook = (wrapper: VueWrapper) =>
    wrapper.find('[data-setting="panel_in_sidebar"] [role="switch"]');
  const xray = (wrapper: VueWrapper) =>
    wrapper.find('[data-setting="xray_in_sidebar"] [role="switch"]');

  it("is the first card, Spook and X-ray on unless somebody switched them off", async () => {
    const { hass } = homeAssistant();
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");

    const first = wrapper.find('[data-section="sidebar"] section');
    expect(first.attributes()).toHaveProperty("data-own-items");
    expect(spook(wrapper).attributes("aria-checked")).toBe("true");
    expect(xray(wrapper).attributes("aria-checked")).toBe("true");
  });

  it("says why the switches are not there when the settings cannot be read", async () => {
    const { hass, state } = homeAssistant();
    state.refuseSettings = { code: "unknown_error", message: "Nope" };
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");

    expect(wrapper.find("[data-own-items]").exists()).toBe(false);
    expect(wrapper.find("[data-own-items-problem]").text()).toContain(
      "settings_page.own.problems.failed",
    );
  });

  it("previews only the items that are switched on", async () => {
    const { hass, state } = homeAssistant();
    state.settings.xray_in_sidebar = false;
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");

    const preview = wrapper.find("[data-own-items-preview]");
    expect(preview.find('[data-preview-item="panel"]').text()).toBe("Spook");
    expect(preview.find('[data-preview-item="xray"]').exists()).toBe(false);
  });

  it("saves Spook's item the moment it is flipped", async () => {
    const { hass, callWS, state } = homeAssistant();
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");

    await spook(wrapper).trigger("click");
    await flushPromises();

    expect(settingUpdates(callWS)).toEqual([
      { type: "spook/settings/update", panel_in_sidebar: false },
    ]);
    expect(state.settings.panel_in_sidebar).toBe(false);
    expect(wrapper.find('[data-preview-item="panel"]').exists()).toBe(false);
  });

  it("saves X-ray's item the moment it is flipped", async () => {
    const { hass, callWS, state } = homeAssistant();
    const { wrapper } = await mountPanel(withPanels(hass), "/sidebar");

    await xray(wrapper).trigger("click");
    await flushPromises();

    expect(settingUpdates(callWS)).toEqual([
      { type: "spook/settings/update", xray_in_sidebar: false },
    ]);
    expect(state.settings.xray_in_sidebar).toBe(false);
  });
});
