import type { LocalizeValues } from "@spook/shared/hass";
import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RETRY_AFTER } from "../src/composables/rules";
import { boldParts, confirmationOf } from "../src/labs";
import { homeAssistant, mountPanel, previewFeature } from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Labs with Spook's three, and one of somebody else. */
const labsOf = (state: ReturnType<typeof homeAssistant>["state"]) => {
  state.labs = [
    previewFeature({ preview_feature: "dashboard_elements" }),
    previewFeature({
      preview_feature: "panel",
      enabled: true,
      learn_more_url: "https://spook.boo/panel",
    }),
    previewFeature({
      preview_feature: "discovery",
      learn_more_url: "https://spook.boo/discovery",
    }),
    previewFeature({
      domain: "kitchen_sink",
      preview_feature: "special_repair",
    }),
  ];
};

/**
 * A Home Assistant whose strings know only what Spook has: no sentence to
 * confirm switching discovery on, like in `en.json`.
 */
const settingsHomeAssistant = () => {
  const home = homeAssistant();
  labsOf(home.state);
  const known = home.hass.localize;
  home.hass.localize = vi.fn((key: string, values?: LocalizeValues) =>
    key.endsWith("discovery.enable_confirmation") ||
    key.endsWith("panel.enable_confirmation") ||
    key.endsWith("panel.disable_confirmation")
      ? ""
      : known(key, values),
  );
  return home;
};

const modal = () => document.body.querySelector('[role="dialog"]');
const press = async (selector: string) => {
  document.body.querySelector<HTMLElement>(selector)?.click();
  await flushPromises();
};

describe("what asks first", () => {
  const has = (key: string) => key === "dashboard_elements.enable_confirmation";

  it("asks with Labs' own sentence where Spook has one", () => {
    expect(confirmationOf("dashboard_elements", true, has)).toEqual({
      key: "dashboard_elements.enable_confirmation",
      panel: false,
    });
    expect(confirmationOf("discovery", true, has)).toBeUndefined();
  });

  it("always asks before the panel goes, the page with it", () => {
    expect(confirmationOf("panel", false, has)).toEqual({
      key: "settings_page.panel_off.text",
      panel: true,
    });
    expect(confirmationOf("panel", true, has)).toBeUndefined();
  });

  it("cuts a description at its bold, and keeps the rest as text", () => {
    expect(boldParts("Open **Settings** > **Labs**.")).toEqual([
      { text: "Open ", bold: false },
      { text: "Settings", bold: true },
      { text: " > ", bold: false },
      { text: "Labs", bold: true },
      { text: ".", bold: false },
    ]);
    expect(boldParts("<b>not html</b>")).toEqual([
      { text: "<b>not html</b>", bold: false },
    ]);
  });
});

describe("the settings page", () => {
  it("shows Spook's preview features, with their docs and switches", async () => {
    const { hass } = settingsHomeAssistant();

    const { wrapper } = await mountPanel(hass, "/settings");

    const rows = wrapper.findAll("[data-feature]");
    expect(rows.map((row) => row.attributes("data-feature"))).toEqual([
      "dashboard_elements",
      "panel",
      "discovery",
    ]);
    expect(rows[1]!.find("[data-name]").text()).toBe(
      "<component.spook.preview_features.panel.name>",
    );
    expect(rows[1]!.find("[data-docs]").attributes("href")).toBe(
      "https://spook.boo/panel",
    );
    expect(
      rows.map((row) => row.find('[role="switch"]').attributes("aria-checked")),
    ).toEqual(["false", "true", "false"]);
  });

  it("follows every switch of Spook, and nobody else's", async () => {
    const { hass, followedFeatures } = settingsHomeAssistant();

    await mountPanel(hass, "/settings");

    expect(followedFeatures()).toEqual([
      "dashboard_elements",
      "discovery",
      "panel",
    ]);
  });

  it("follows a switch in Labs without a reload", async () => {
    const { hass, switchInLabs } = settingsHomeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    switchInLabs("discovery", true);
    await flushPromises();

    expect(
      wrapper
        .find('[data-feature="discovery"] [role="switch"]')
        .attributes("aria-checked"),
    ).toBe("true");
  });

  it("switches straight away where Labs does not ask", async () => {
    const { hass, callWS, state } = settingsHomeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    await wrapper
      .find('[data-feature="discovery"] [role="switch"]')
      .trigger("click");
    await flushPromises();

    expect(callWS).toHaveBeenCalledWith({
      type: "labs/update",
      domain: "spook",
      preview_feature: "discovery",
      enabled: true,
    });
    expect(
      state.labs.find((item) => item.preview_feature === "discovery"),
    ).toMatchObject({ enabled: true });
    expect(
      wrapper
        .find('[data-feature="discovery"] [role="switch"]')
        .attributes("aria-checked"),
    ).toBe("true");
  });

  it("asks first with Labs' sentence, and does nothing on cancel", async () => {
    const { hass, callWS } = settingsHomeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    await wrapper
      .find('[data-feature="dashboard_elements"] [role="switch"]')
      .trigger("click");
    await flushPromises();

    expect(modal()?.textContent).toContain(
      "<component.spook.preview_features.dashboard_elements.enable_confirmation>",
    );

    await press("[data-cancel]");

    expect(callWS).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "labs/update" }),
    );
    expect(
      wrapper
        .find('[data-feature="dashboard_elements"] [role="switch"]')
        .attributes("aria-checked"),
    ).toBe("false");
  });

  it("switches the panel off only after saying so, then opens Labs", async () => {
    const navigate = vi.fn();
    const parent = { customPanel: { navigate } } as unknown as Window;
    vi.spyOn(window, "parent", "get").mockReturnValue(
      parent as Window & typeof globalThis,
    );
    const { hass, state } = settingsHomeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    await wrapper
      .find('[data-feature="panel"] [role="switch"]')
      .trigger("click");
    await flushPromises();

    expect(modal()?.textContent).toContain(
      "<component.spook.config_panel.settings_page.panel_off.text>",
    );
    expect(navigate).not.toHaveBeenCalled();

    await press("[data-go]");

    expect(
      state.labs.find((item) => item.preview_feature === "panel"),
    ).toMatchObject({ enabled: false });
    expect(navigate).toHaveBeenCalledExactlyOnceWith("/config/labs");
  });

  it("says when Home Assistant refuses, and the switch stays", async () => {
    const { hass, state } = settingsHomeAssistant();
    state.refuseLabsUpdate = { code: "unknown_error", message: "Nope" };
    const { wrapper } = await mountPanel(hass, "/settings");

    await wrapper
      .find('[data-feature="discovery"] [role="switch"]')
      .trigger("click");
    await flushPromises();

    expect(document.body.textContent).toContain(
      "<component.spook.config_panel.settings_page.refused>",
    );
    expect(
      wrapper
        .find('[data-feature="discovery"] [role="switch"]')
        .attributes("aria-checked"),
    ).toBe("false");
  });

  it("says so when Labs cannot be asked", async () => {
    const { hass, state } = settingsHomeAssistant();
    state.refuseLabs = { code: "unauthorized", message: "Unauthorized" };

    const { wrapper } = await mountPanel(hass, "/settings");

    expect(wrapper.find("[data-problem]").exists()).toBe(true);
    expect(wrapper.find("[data-previews]").exists()).toBe(false);
  });

  it("waits with the switches until Labs' strings are in, and asks again", async () => {
    vi.useFakeTimers();
    const { hass } = settingsHomeAssistant();
    const loaded = hass.loadBackendTranslation;
    let refuse = true;
    hass.loadBackendTranslation = vi.fn(async (category, integration) => {
      if (category === "preview_features" && refuse) {
        throw new Error("No strings now");
      }
      return loaded(category, integration);
    });

    const { wrapper } = await mountPanel(hass, "/settings");

    // The rest of the panel does not wait for them.
    expect(wrapper.find("[data-previews]").exists()).toBe(true);
    const discovery = () =>
      wrapper.find('[data-feature="discovery"] [role="switch"]');
    expect(discovery().attributes("disabled")).toBeDefined();

    refuse = false;
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(discovery().attributes("disabled")).toBeUndefined();
  });

  it("holds the switches after a change of language, until its strings are in", async () => {
    const { hass, callWS } = settingsHomeAssistant();
    const { wrapper, hassRef } = await mountPanel(hass, "/settings");
    let release!: () => void;
    const loaded = hass.loadBackendTranslation;
    hassRef.value = {
      ...hass,
      language: "nl",
      loadBackendTranslation: vi.fn(async (category, integration) => {
        if (category === "preview_features") {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        return loaded(category, integration);
      }),
    };
    await flushPromises();

    const discovery = () =>
      wrapper.find('[data-feature="discovery"] [role="switch"]');
    expect(discovery().attributes("disabled")).toBeDefined();
    await discovery().trigger("click");
    await flushPromises();
    expect(callWS).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "labs/update" }),
    );

    release();
    await flushPromises();

    expect(discovery().attributes("disabled")).toBeUndefined();
  });

  it("stops following Labs when the page goes", async () => {
    const { hass, followedFeatures } = settingsHomeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    wrapper.unmount();
    await flushPromises();

    expect(followedFeatures()).toEqual([]);
  });
});
