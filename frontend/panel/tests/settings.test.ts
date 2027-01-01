import {
  enableAutoUnmount,
  flushPromises,
  type VueWrapper,
} from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  homeAssistant,
  homeAssistantIcons,
  mountPanel,
} from "./home-assistant";

const scrolled: Element[] = [];

beforeEach(() => {
  scrolled.length = 0;
  // jsdom lays nothing out, and has no scrolling to do.
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };
});

afterEach(() => {
  document.body.innerHTML = "";
  delete (Element.prototype as Partial<Element>).scrollIntoView;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (window as { customIcons?: unknown }).customIcons;
  delete (window as { customIconsets?: unknown }).customIconsets;
});

// The settings count the pages that have them open: each page goes before
// the next test.
enableAutoUnmount(afterEach);

describe("the Settings page", () => {
  it("has my settings, what I skip, what is outside, the sidebar, the code editor and this browser, in that order", async () => {
    const { hass } = homeAssistant();

    const { wrapper } = await mountPanel(hass, "/settings");

    expect(
      wrapper
        .findAll("[data-section]")
        .map((s) => s.attributes("data-section")),
    ).toEqual([
      "spook",
      "skipped",
      "outside",
      "sidebar",
      "code_editor",
      "browser",
    ]);
    expect(
      wrapper
        .findAll("[data-jump-to]")
        .map((j) => j.attributes("data-jump-to")),
    ).toEqual([
      "spook",
      "skipped",
      "outside",
      "sidebar",
      "code_editor",
      "browser",
    ]);
  });

  it.each([
    ["/timeline?days=7", "/home/timeline?days=7", "home"],
    ["/repairs?rule=one", "/repairs/findings?rule=one", "repairs"],
    ["/rules?rule=one", "/repairs/checks?rule=one", "repairs"],
    ["/things", "/repairs/findings?view=room", "repairs"],
    [
      "/repairs/things?rule=one",
      "/repairs/findings?rule=one&view=room",
      "repairs",
    ],
    ["/icons?clean=one.svg", "/tools/icons?clean=one.svg", "tools"],
    ["/sessions", "/tools/sessions", "tools"],
    ["/sidebar?from=link", "/settings?from=link&section=sidebar", "settings"],
  ])(
    "opens the bookmark %s in its group",
    async (bookmark, destination, group) => {
      // The Icons tab reads Home Assistant's icons, not the network.
      homeAssistantIcons();
      const { wrapper, router } = await mountPanel(
        homeAssistant().hass,
        bookmark,
      );
      expect(router.currentRoute.value.fullPath).toBe(destination);
      // The panel's own tabs come first: a page can have tabs of its own,
      // like the views of Findings.
      const shell = wrapper.find("[role=tablist]");
      expect(shell.findAll("[role=tab]")).toHaveLength(5);
      expect(shell.find("[role=tab][aria-selected=true]").text()).toContain(
        `shell.tabs.${group}`,
      );
      expect(wrapper.text()).not.toContain("shell.greeting");
    },
  );

  it("opens on the part a link asks for, its heading in focus", async () => {
    const { hass } = homeAssistant();

    await mountPanel(hass, "/settings?section=browser");

    const part = document.querySelector('[data-section="browser"]');
    expect(scrolled).toContain(part);
    expect(document.activeElement).toBe(part?.querySelector("h2"));
  });

  it("goes to a part when it is selected, and puts it in the address", async () => {
    const { hass } = homeAssistant();
    const { wrapper, router } = await mountPanel(hass, "/settings");

    await wrapper.find('[data-jump-to="skipped"]').trigger("click");
    await flushPromises();

    expect(router.currentRoute.value.fullPath).toBe(
      "/settings?section=skipped",
    );
    expect(scrolled[scrolled.length - 1]).toBe(
      document.querySelector('[data-section="skipped"]'),
    );
  });

  it("goes there again when the part in the address is selected again", async () => {
    const { hass } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings?section=skipped");
    scrolled.length = 0;

    await wrapper.find('[data-jump-to="skipped"]').trigger("click");

    expect(scrolled).toEqual([
      document.querySelector('[data-section="skipped"]'),
    ]);
  });

  it("leaves a click with a modifier to the browser, for a new tab", async () => {
    const { hass } = homeAssistant();
    const { wrapper, router } = await mountPanel(hass, "/settings");

    const link = wrapper.find('[data-jump-to="browser"]');
    expect(link.attributes("href")).toBe("/settings?section=browser");
    await link.trigger("click", { ctrlKey: true });
    await flushPromises();

    expect(router.currentRoute.value.fullPath).toBe("/settings");
    expect(scrolled).toEqual([]);
  });

  it("ignores a part it does not have", async () => {
    const { hass } = homeAssistant();

    const { wrapper } = await mountPanel(hass, "/settings?section=attic");

    expect(wrapper.find("[data-section]").exists()).toBe(true);
    expect(scrolled).toEqual([]);
  });
});

describe("the switch of the code editor", () => {
  const codeEditor = (wrapper: VueWrapper) =>
    wrapper.find('[data-user-setting="code_editor"] [role="switch"]');

  const saves = (callWS: ReturnType<typeof homeAssistant>["callWS"]) =>
    callWS.mock.calls
      .map(([message]) => message)
      .filter((message) => message.type === "frontend/set_user_data");

  it("is on unless the user switched it off", async () => {
    const { hass } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    expect(codeEditor(wrapper).attributes("aria-checked")).toBe("true");
    expect(wrapper.find("[data-code-editor]").text()).toContain(
      "<component.spook.config_panel.settings_page.code_editor.help.description>",
    );
  });

  it("saves for the user alone, next to what is kept already", async () => {
    const { hass, callWS, state } = homeAssistant();
    state.userData = { something_else: 1 };
    const { wrapper } = await mountPanel(hass, "/settings");

    await codeEditor(wrapper).trigger("click");
    await flushPromises();

    expect(saves(callWS)).toEqual([
      {
        type: "frontend/set_user_data",
        key: "spook",
        value: { something_else: 1, code_editor: false },
      },
    ]);
    expect(codeEditor(wrapper).attributes("aria-checked")).toBe("false");
  });

  it("follows a flip from another browser without a reload", async () => {
    const { hass, changeUserData } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    changeUserData({ code_editor: false });
    await flushPromises();

    expect(codeEditor(wrapper).attributes("aria-checked")).toBe("false");
  });

  it("says when Home Assistant refuses, and the switch stays", async () => {
    const { hass, state } = homeAssistant();
    state.refuseUserData = { code: "unknown_error", message: "Nope" };
    const { wrapper } = await mountPanel(hass, "/settings");

    await codeEditor(wrapper).trigger("click");
    await flushPromises();

    expect(document.body.textContent).toContain(
      "<component.spook.config_panel.settings_page.code_editor.refused>",
    );
    expect(codeEditor(wrapper).attributes("aria-checked")).toBe("true");
  });

  it("reads something kept by hand that is no object as nothing kept", async () => {
    const { hass, state } = homeAssistant();
    state.userData = "nonsense" as never;
    const { wrapper } = await mountPanel(hass, "/settings");

    expect(codeEditor(wrapper).attributes("aria-checked")).toBe("true");
  });
});

describe("the theme and mode of the code editor", () => {
  const select = (wrapper: VueWrapper, setting: string) =>
    wrapper
      .find(`[data-user-setting="${setting}"]`)
      .findComponent({ name: "Select" });

  // What reaches Home Assistant: a value left undefined is not sent.
  const saved = (callWS: ReturnType<typeof homeAssistant>["callWS"]) =>
    callWS.mock.calls
      .map(([message]) => message)
      .filter((message) => message.type === "frontend/set_user_data")
      .map((message) => JSON.parse(JSON.stringify(message.value)));

  const withThemes = () => {
    const home = homeAssistant();
    home.hass.themes = {
      darkMode: false,
      theme: "default",
      themes: { nord: {}, "Catppuccin Latte": {} },
    };
    return home;
  };

  it("follows Home Assistant until something else is picked", async () => {
    const { hass } = withThemes();
    const { wrapper } = await mountPanel(hass, "/settings");

    expect(select(wrapper, "code_editor_theme").props("modelValue")).toBe(
      "__same__",
    );
    expect(select(wrapper, "code_editor_mode").props("modelValue")).toBe(
      "__same__",
    );
  });

  it("offers Home Assistant's default and every installed theme", async () => {
    const { hass } = withThemes();
    const { wrapper } = await mountPanel(hass, "/settings");

    const items = select(wrapper, "code_editor_theme").props("items") as {
      value: string;
    }[];
    expect(items.map((item) => item.value)).toEqual([
      "__same__",
      "default",
      "Catppuccin Latte",
      "nord",
    ]);
  });

  it("saves a pick next to what is kept, and forgets it for Same as Home Assistant", async () => {
    const { hass, callWS, state } = withThemes();
    state.userData = { code_editor: true };
    const { wrapper } = await mountPanel(hass, "/settings");

    select(wrapper, "code_editor_theme").vm.$emit("update:modelValue", "nord");
    await flushPromises();
    select(wrapper, "code_editor_mode").vm.$emit("update:modelValue", "dark");
    await flushPromises();

    expect(select(wrapper, "code_editor_theme").props("modelValue")).toBe(
      "nord",
    );
    expect(select(wrapper, "code_editor_mode").props("modelValue")).toBe(
      "dark",
    );

    select(wrapper, "code_editor_theme").vm.$emit(
      "update:modelValue",
      "__same__",
    );
    await flushPromises();

    expect(saved(callWS)).toEqual([
      { code_editor: true, code_editor_theme: "nord" },
      {
        code_editor: true,
        code_editor_theme: "nord",
        code_editor_mode: "dark",
      },
      { code_editor: true, code_editor_mode: "dark" },
    ]);
  });

  it("shows a theme that went as following Home Assistant", async () => {
    const { hass, state } = withThemes();
    state.userData = { code_editor_theme: "gone" };
    const { wrapper } = await mountPanel(hass, "/settings");

    expect(select(wrapper, "code_editor_theme").props("modelValue")).toBe(
      "__same__",
    );
  });

  it("cannot be changed while Spook is switched off in the code editor", async () => {
    const { hass, state } = withThemes();
    state.userData = { code_editor: false };
    const { wrapper } = await mountPanel(hass, "/settings");

    expect(select(wrapper, "code_editor_theme").props("disabled")).toBe(true);
    expect(select(wrapper, "code_editor_mode").props("disabled")).toBe(true);
  });
});

describe("the parts of the code editor", () => {
  const part = (wrapper: VueWrapper, name: string) =>
    wrapper.find(`[data-user-setting="code_editor_${name}"] [role="switch"]`);

  const saved = (callWS: ReturnType<typeof homeAssistant>["callWS"]) =>
    callWS.mock.calls
      .map(([message]) => message)
      .filter((message) => message.type === "frontend/set_user_data")
      .map((message) => JSON.parse(JSON.stringify(message.value)));

  const PARTS = [
    "entity_names",
    "area_names",
    "device_names",
    "floor_names",
    "label_names",
    "icon_previews",
    "color_previews",
    "template_checks",
    "live_triggers",
  ];

  it("has a switch for each, in groups, all on when nothing is kept", async () => {
    const { hass } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    expect(
      wrapper
        .findAll("[data-code-editor-group]")
        .map((group) => group.attributes("data-code-editor-group")),
    ).toEqual(["names", "previews", "checks", "live"]);
    for (const name of PARTS) {
      expect(part(wrapper, name).attributes("aria-checked")).toBe("true");
    }
  });

  it("saves one switched off next to what is kept, and forgets it when back on", async () => {
    const { hass, callWS, state } = homeAssistant();
    state.userData = { code_editor_theme: "nord" };
    const { wrapper } = await mountPanel(hass, "/settings");

    await part(wrapper, "device_names").trigger("click");
    await flushPromises();
    expect(part(wrapper, "device_names").attributes("aria-checked")).toBe(
      "false",
    );
    expect(part(wrapper, "area_names").attributes("aria-checked")).toBe("true");

    await part(wrapper, "device_names").trigger("click");
    await flushPromises();

    expect(saved(callWS)).toEqual([
      { code_editor_theme: "nord", code_editor_device_names: false },
      { code_editor_theme: "nord" },
    ]);
  });

  it("follows a flip from another browser", async () => {
    const { hass, changeUserData } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    changeUserData({ code_editor_icon_previews: false });
    await flushPromises();

    expect(part(wrapper, "icon_previews").attributes("aria-checked")).toBe(
      "false",
    );
    expect(part(wrapper, "color_previews").attributes("aria-checked")).toBe(
      "true",
    );
  });

  it("cannot be flipped while Spook is switched off in the code editor", async () => {
    const { hass, state } = homeAssistant();
    state.userData = { code_editor: false };
    const { wrapper } = await mountPanel(hass, "/settings");

    for (const name of PARTS) {
      expect(part(wrapper, name).attributes("disabled")).toBeDefined();
    }
  });

  it("says the live triggers cannot show in the preview", async () => {
    const { hass } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    expect(
      wrapper
        .find('[data-user-setting="code_editor_live_triggers"]')
        .find("[data-code-editor-live-note]")
        .text(),
    ).toContain("live_triggers.note");
  });

  // The page around the panel, with its code editor already loaded, and
  // the frame the panel is in.
  const withHomeAssistant = async (
    test: (frame: HTMLElement) => Promise<void>,
  ) => {
    const main = {
      customElements: {
        get: (tag: string) => (tag === "ha-code-editor" ? class {} : undefined),
      },
      document: {
        createElement: (tag: string) => document.createElement(tag),
        documentElement: document.documentElement,
      },
      getComputedStyle: () => Object.assign([], { getPropertyValue: () => "" }),
      ShadowRoot: class {},
      Event,
    };
    const frame = document.createElement("div");
    Object.defineProperty(window, "parent", {
      configurable: true,
      value: main,
    });
    Object.defineProperty(window, "frameElement", {
      configurable: true,
      value: frame,
    });

    try {
      await test(frame);
    } finally {
      Object.defineProperty(window, "parent", {
        configurable: true,
        value: window,
      });
      Object.defineProperty(window, "frameElement", {
        configurable: true,
        value: null,
      });
    }
  };

  const previewEditor = async () => {
    const { hass } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");
    await flushPromises();
    const editor = wrapper
      .find("[data-code-editor-preview]")
      .find("ha-code-editor");
    expect(editor.exists()).toBe(true);
    return { wrapper, editor: editor.element as HTMLElement };
  };

  it("has the template checks take the preview for the automation it is", async () => {
    await withHomeAssistant(async () => {
      const { editor } = await previewEditor();
      expect(editor.dataset.spookCheckKind).toBe("automation");
    });
  });

  it("reads left to right, whatever the language", async () => {
    await withHomeAssistant(async () => {
      const { editor } = await previewEditor();
      expect(editor.parentElement?.dir).toBe("ltr");
    });
  });

  // Home Assistant's provider of states on the frame, as far as the preview
  // reaches it: a subscription, and its end.
  const provideStates = (frame: HTMLElement) => {
    const subscribed = new Set<unknown>();
    frame.addEventListener("context-request", (event) => {
      const { callback } = event as Event & {
        callback: (value: unknown, unsubscribe: () => void) => void;
      };
      subscribed.add(callback);
      callback({}, () => subscribed.delete(callback));
    });
    const ask = (editor: HTMLElement) =>
      editor.dispatchEvent(
        Object.assign(
          new Event("context-request", { bubbles: true, composed: true }),
          { context: "states", callback: () => {}, subscribe: true },
        ),
      );
    return { subscribed, ask };
  };

  it("lets Home Assistant hand the preview its states, until it goes", async () => {
    await withHomeAssistant(async (frame) => {
      const { subscribed, ask } = provideStates(frame);
      const { wrapper, editor } = await previewEditor();
      ask(editor);
      expect(subscribed.size).toBe(1);

      wrapper.unmount();
      expect(editor.isConnected).toBe(false);
      expect(subscribed.size).toBe(0);
      ask(editor);
      expect(subscribed.size).toBe(0);
    });
  });

  it("ends what the preview subscribed to when Home Assistant drops the frame", async () => {
    await withHomeAssistant(async (frame) => {
      const { subscribed, ask } = provideStates(frame);
      const { editor } = await previewEditor();
      ask(editor);
      expect(subscribed.size).toBe(1);

      // Its document is on its way out: the editor stays where it is.
      window.dispatchEvent(new Event("pagehide"));
      expect(subscribed.size).toBe(0);
      expect(editor.isConnected).toBe(true);
    });
  });

  it("shows no preview where Home Assistant has no code editor to lend", async () => {
    const { hass } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    const preview = wrapper.find("[data-code-editor-preview]");
    expect(preview.exists()).toBe(true);
    expect(preview.isVisible()).toBe(false);
    expect(preview.find("ha-code-editor").exists()).toBe(false);
  });
});
