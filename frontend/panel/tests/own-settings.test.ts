import type { HomeAssistant } from "@spook/shared/hass";
import {
  enableAutoUnmount,
  flushPromises,
  type VueWrapper,
} from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SAVE_AFTER } from "../src/composables/settings";
import { RETRY_AFTER } from "../src/composables/rules";
import { homeAssistant, mountPanel } from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
});

// Every page goes after its test, before the page is emptied: what the
// settings keep outside a page counts the pages that are open. Hooks after
// a test run last registered first.
enableAutoUnmount(afterEach);

const field = (wrapper: VueWrapper) =>
  wrapper.find<HTMLInputElement>("[data-batteries] input");

/** Types a level into the field, the way somebody does, and leaves it. */
const type = async (wrapper: VueWrapper, value: string) => {
  const input = field(wrapper);
  await input.setValue(value);
  await input.trigger("blur");
  await flushPromises();
};

const updates = (callWS: ReturnType<typeof homeAssistant>["callWS"]) =>
  callWS.mock.calls
    .map(([message]) => message)
    .filter((message) => message.type === "spook/settings/update");

describe("the settings page", () => {
  it("names what a setting does, never the key it is stored under", async () => {
    const { hass, state } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");
    // The strings here are their own keys between brackets. Those are not
    // what somebody reads, so they are left out.
    const text = wrapper
      .text()
      .split("<")
      .map((part, index) =>
        index === 0 ? part : part.slice(part.indexOf(">") + 1),
      )
      .join("");

    // Every setting has its row, by its name: only its key is not shown.
    expect(
      wrapper
        .findAll("[data-setting]")
        .map((row) => row.attributes("data-setting"))
        .sort(),
    ).toEqual(Object.keys(state.settings).sort());
    for (const key of Object.keys(state.settings)) {
      expect(text).not.toContain(key);
    }
  });
});

describe("the switch of discovery", () => {
  const discovery = (wrapper: VueWrapper) =>
    wrapper.find('[data-setting="discovery"] [role="switch"]');

  it("is on unless somebody switched it off", async () => {
    const { hass } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    expect(discovery(wrapper).attributes("aria-checked")).toBe("true");
    expect(wrapper.find("[data-discovery]").text()).toContain(
      "<component.spook.config_panel.settings_page.discovery.find_devices.description>",
    );
  });

  it("saves the moment it is flipped", async () => {
    const { hass, callWS, state } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    await discovery(wrapper).trigger("click");
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", discovery: false },
    ]);
    expect(state.settings.discovery).toBe(false);
    expect(discovery(wrapper).attributes("aria-checked")).toBe("false");
  });

  it("follows a flip from elsewhere without a reload", async () => {
    const { hass, changeSettings } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    changeSettings({ discovery: false });
    await flushPromises();

    expect(discovery(wrapper).attributes("aria-checked")).toBe("false");
  });

  it("says when Home Assistant refuses, and the switch stays", async () => {
    const { hass, state } = homeAssistant();
    state.refuseSettingsUpdate = { code: "unknown_error", message: "Nope" };
    const { wrapper } = await mountPanel(hass, "/settings");

    await discovery(wrapper).trigger("click");
    await flushPromises();

    expect(document.body.textContent).toContain(
      "<component.spook.config_panel.settings_page.refused>",
    );
    expect(discovery(wrapper).attributes("aria-checked")).toBe("true");
    expect(state.settings.discovery).toBe(true);
  });

  it("asks again when Spook was not there yet, without a toast", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    state.refuseSettingsUpdate = { code: "not_loaded", message: "Reloading" };
    await discovery(wrapper).trigger("click");
    await flushPromises();

    // Not refused, only asked too early: no toast with its message, and
    // the switch keeps waiting.
    expect(document.body.textContent).not.toContain("Reloading");
    expect(discovery(wrapper).attributes("disabled")).toBeDefined();

    state.refuseSettingsUpdate = undefined;
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", discovery: false },
      { type: "spook/settings/update", discovery: false },
    ]);
    expect(state.settings.discovery).toBe(false);
    expect(discovery(wrapper).attributes("aria-checked")).toBe("false");
    expect(discovery(wrapper).attributes("disabled")).toBeUndefined();
  });

  it("waits for the answer before it takes another flip", async () => {
    const { hass, callWS, holdSettingsUpdates } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");
    const release = holdSettingsUpdates();

    await discovery(wrapper).trigger("click");
    await flushPromises();
    expect(discovery(wrapper).attributes("disabled")).toBeDefined();

    release();
    await flushPromises();

    expect(discovery(wrapper).attributes("disabled")).toBeUndefined();
    expect(updates(callWS)).toHaveLength(1);
  });
});

describe("where VS Code may connect from", () => {
  const access = (wrapper: VueWrapper) =>
    wrapper
      .find('[data-setting="vscode_access"]')
      .findComponent({ name: "Select" });
  const note = (wrapper: VueWrapper) =>
    wrapper.find('[data-setting="vscode_access"] [data-choice-note]').text();

  it("is the home network unless somebody picked another, with what that means", async () => {
    const { hass } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    expect(access(wrapper).props("modelValue")).toBe("home_network");
    expect(
      (access(wrapper).props("items") as { value: string }[]).map(
        ({ value }) => value,
      ),
    ).toEqual([
      "anywhere",
      "home_network_tailscale",
      "home_network",
      "nowhere",
    ]);
    expect(note(wrapper)).toBe(
      "<component.spook.config_panel.settings_page.vscode.access.home_network_note>",
    );
  });

  it("saves the moment another is picked", async () => {
    const { hass, callWS, state } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    access(wrapper).vm.$emit("update:modelValue", "anywhere");
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", vscode_access: "anywhere" },
    ]);
    expect(state.settings.vscode_access).toBe("anywhere");
    expect(access(wrapper).props("modelValue")).toBe("anywhere");
    expect(note(wrapper)).toBe(
      "<component.spook.config_panel.settings_page.vscode.access.anywhere_note>",
    );
  });

  it("follows a pick from elsewhere without a reload", async () => {
    const { hass, changeSettings } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    changeSettings({ vscode_access: "nowhere" });
    await flushPromises();

    expect(access(wrapper).props("modelValue")).toBe("nowhere");
  });

  it("says when Home Assistant refuses, and the pick stays", async () => {
    const { hass, state } = homeAssistant();
    state.refuseSettingsUpdate = { code: "unknown_error", message: "Nope" };
    const { wrapper } = await mountPanel(hass, "/settings");

    access(wrapper).vm.$emit("update:modelValue", "nowhere");
    await flushPromises();

    expect(document.body.textContent).toContain(
      "<component.spook.config_panel.settings_page.refused_choice>",
    );
    expect(access(wrapper).props("modelValue")).toBe("home_network");
    expect(state.settings.vscode_access).toBe("home_network");
  });
});

describe("the bar on top, by where the panel is", () => {
  const spookInSidebar = (hass: HomeAssistant, title: string | null) => {
    hass.panels = {
      spook: {
        component_name: "custom",
        icon: title ? "spook:ghost" : null,
        title,
        url_path: "spook",
        require_admin: true,
        show_in_sidebar: true,
      },
    };
  };

  it("goes back to Spook's card when the panel is not in the sidebar", async () => {
    const { hass } = homeAssistant();
    spookInSidebar(hass, null);
    const { wrapper } = await mountPanel(hass, "/settings", "spook", true);

    expect(
      wrapper.find("a[href='/config/integrations/integration/spook']").exists(),
    ).toBe(true);
    expect(wrapper.find("[data-open-sidebar]").exists()).toBe(false);
  });

  it("opens the sidebar when narrow, and has no way back, from the sidebar", async () => {
    const { hass } = homeAssistant();
    spookInSidebar(hass, "Spook");
    const { wrapper } = await mountPanel(hass, "/settings", "spook", true);

    expect(
      wrapper.find("a[href='/config/integrations/integration/spook']").exists(),
    ).toBe(false);
    expect(wrapper.find("[data-open-sidebar]").attributes("aria-label")).toBe(
      "<component.spook.config_panel.shell.open_sidebar>",
    );
  });

  it("has neither when wide, from the sidebar", async () => {
    const { hass } = homeAssistant();
    spookInSidebar(hass, "Spook");
    const { wrapper } = await mountPanel(hass, "/settings");

    expect(
      wrapper.find("a[href='/config/integrations/integration/spook']").exists(),
    ).toBe(false);
    expect(wrapper.find("[data-open-sidebar]").exists()).toBe(false);
  });
});

describe("the grace of unused custom integrations", () => {
  const grace = (wrapper: VueWrapper) =>
    wrapper.find<HTMLInputElement>(
      '[data-setting="unused_custom_integrations_grace_days"] input',
    );

  it("shows the days Spook goes by, and saves another number", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");
    expect(grace(wrapper).element.value).toBe("7");

    // Its unit is read out with it.
    const unit = grace(wrapper).attributes("aria-describedby");
    expect(document.getElementById(unit!)?.textContent).toBe(
      "<component.spook.config_panel.settings_page.units.days>",
    );

    await grace(wrapper).setValue("30");
    await grace(wrapper).trigger("blur");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();

    expect(updates(callWS)).toEqual([
      {
        type: "spook/settings/update",
        unused_custom_integrations_grace_days: 30,
      },
    ]);
    expect(state.settings.unused_custom_integrations_grace_days).toBe(30);
    expect(grace(wrapper).element.value).toBe("30");
  });
});

describe("the grace of new areas, floors, labels and blueprints", () => {
  it("shows the day Spook goes by, and saves another number", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");
    const tidiness = () =>
      wrapper.find<HTMLInputElement>(
        '[data-setting="tidiness_grace_days"] input',
      );
    expect(tidiness().element.value).toBe("1");

    await tidiness().setValue("3");
    await tidiness().trigger("blur");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();

    expect(updates(callWS).slice(-1)[0]).toEqual({
      type: "spook/settings/update",
      tidiness_grace_days: 3,
    });
    expect(state.settings.tidiness_grace_days).toBe(3);
  });
});

describe("how long before something costs happiness", () => {
  it("shows the hours Spook goes by, and saves another number", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");
    const countsAfter = () =>
      wrapper.find<HTMLInputElement>(
        '[data-setting="happiness_counts_after_hours"] input',
      );
    expect(countsAfter().element.value).toBe("24");

    await countsAfter().setValue("48");
    await countsAfter().trigger("blur");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();

    expect(updates(callWS).slice(-1)[0]).toEqual({
      type: "spook/settings/update",
      happiness_counts_after_hours: 48,
    });
    expect(state.settings.happiness_counts_after_hours).toBe(48);
  });
});

describe("how late the automatic backup can be", () => {
  it("shows the days Spook goes by, and saves another number", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");
    const backupLate = () =>
      wrapper.find<HTMLInputElement>('[data-setting="backup_late_days"] input');
    expect(backupLate().element.value).toBe("1");

    await backupLate().setValue("3");
    await backupLate().trigger("blur");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();

    expect(updates(callWS).slice(-1)[0]).toEqual({
      type: "spook/settings/update",
      backup_late_days: 3,
    });
    expect(state.settings.backup_late_days).toBe(3);
  });
});

describe("how long before a failed integration shows", () => {
  it("shows the minutes Spook goes by, and saves another number", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");
    const failedAfter = () =>
      wrapper.find<HTMLInputElement>(
        '[data-setting="failed_integrations_after_minutes"] input',
      );
    expect(failedAfter().element.value).toBe("15");

    await failedAfter().setValue("60");
    await failedAfter().trigger("blur");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();

    expect(updates(callWS).slice(-1)[0]).toEqual({
      type: "spook/settings/update",
      failed_integrations_after_minutes: 60,
    });
    expect(state.settings.failed_integrations_after_minutes).toBe(60);
  });
});

describe("the low battery level", () => {
  it("shows the level Spook goes by", async () => {
    const { hass, state } = homeAssistant();
    state.settings = { ...state.settings, low_battery_level: 25 };

    const { wrapper } = await mountPanel(hass, "/settings");

    expect(field(wrapper).element.value).toBe("25");
  });

  it("saves a moment after the last change, once", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    await type(wrapper, "3");
    await type(wrapper, "35");
    expect(updates(callWS)).toEqual([]);

    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", low_battery_level: 35 },
    ]);
    expect(state.settings.low_battery_level).toBe(35);
    expect(field(wrapper).element.value).toBe("35");
  });

  it("sends an edit made while the save before it is on its way", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state, holdSettingsUpdates } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    // 35 is on its way, and somebody types 20, the level it had before.
    const release = holdSettingsUpdates();
    await type(wrapper, "35");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await type(wrapper, "20");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    expect(field(wrapper).element.value).toBe("20");

    release();
    await flushPromises();
    await vi.advanceTimersByTimeAsync(0);
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", low_battery_level: 35 },
      { type: "spook/settings/update", low_battery_level: 20 },
    ]);
    expect(state.settings.low_battery_level).toBe(20);
    expect(field(wrapper).element.value).toBe("20");
  });

  it("keeps a newer edit when the save before it is refused", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state, holdSettingsUpdates } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    // 35 is on its way, and somebody types 40 before it is refused.
    const release = holdSettingsUpdates();
    await type(wrapper, "35");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await type(wrapper, "40");
    state.refuseSettingsUpdate = { code: "unknown_error", message: "Nope" };
    release();
    await flushPromises();

    expect(field(wrapper).element.value).toBe("40");

    state.refuseSettingsUpdate = undefined;
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", low_battery_level: 35 },
      { type: "spook/settings/update", low_battery_level: 40 },
    ]);
    expect(state.settings.low_battery_level).toBe(40);
    expect(field(wrapper).element.value).toBe("40");
  });

  it("saves once the field takes it, not while it is typed", async () => {
    vi.useFakeTimers();
    const { hass, callWS } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    // Still in the field: not taken yet. Typed, so `input` only: `change`
    // comes with leaving the field.
    field(wrapper).element.value = "35";
    await field(wrapper).trigger("input");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER * 2);
    await flushPromises();
    expect(updates(callWS)).toEqual([]);

    await field(wrapper).trigger("blur");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", low_battery_level: 35 },
    ]);
  });

  it("reads leading zeros the way the field does", async () => {
    vi.useFakeTimers();
    const { hass, callWS } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    await type(wrapper, "0035");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", low_battery_level: 35 },
    ]);
    expect(field(wrapper).element.value).toBe("35");
  });

  it("puts the level back when the field is left empty, and follows again", async () => {
    vi.useFakeTimers();
    const { hass, callWS, changeSettings } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    await type(wrapper, "");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();
    expect(updates(callWS)).toEqual([]);
    expect(field(wrapper).element.value).toBe("20");

    changeSettings({ low_battery_level: 50 });
    await flushPromises();
    expect(field(wrapper).element.value).toBe("50");
  });

  it("lets a page opened again wait for the last save of the one before", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state, holdSettingsUpdates } = homeAssistant();
    const first = await mountPanel(hass, "/settings");

    // 35 is on its way when the page goes.
    const release = holdSettingsUpdates();
    await type(first.wrapper, "35");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    first.wrapper.unmount();

    const again = await mountPanel(hass, "/settings");
    await type(again.wrapper, "40");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();

    // 40 waits for 35 to be answered, and lands after it.
    expect(updates(callWS)).toHaveLength(1);
    release();
    await flushPromises();
    await vi.advanceTimersByTimeAsync(0);
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", low_battery_level: 35 },
      { type: "spook/settings/update", low_battery_level: 40 },
    ]);
    expect(state.settings.low_battery_level).toBe(40);
  });

  it("keeps a newer change of another administrator over its own answer", async () => {
    vi.useFakeTimers();
    const { hass, callWS, changeSettings, state } = homeAssistant();
    const answers = callWS.getMockImplementation()!;
    callWS.mockImplementation(async (message) => {
      if (message.type !== "spook/settings/update") {
        return answers(message);
      }
      // Home Assistant sends the answer and a newer event in one go, and
      // the event is handled first.
      changeSettings({ low_battery_level: 45 });
      return { settings: { ...state.settings, low_battery_level: 35 } };
    });
    const { wrapper } = await mountPanel(hass, "/settings");

    await type(wrapper, "35");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();

    expect(field(wrapper).element.value).toBe("45");
  });

  it("keeps an edit waiting while Spook reloads, and saves it once back", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state, settingsUnloaded } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    // 35 typed, and Spook goes before it is saved.
    await type(wrapper, "35");
    settingsUnloaded();
    state.refuseSettingsUpdate = { code: "not_loaded", message: "Away" };
    await flushPromises();

    // The field stays, under the word that Spook is away, with 35 in it.
    expect(wrapper.find("[data-own-settings] [data-problem]").exists()).toBe(
      true,
    );
    expect(field(wrapper).element.value).toBe("35");

    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    state.refuseSettingsUpdate = undefined;
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(state.settings.low_battery_level).toBe(35);
    expect(updates(callWS).slice(-1)[0]).toEqual({
      type: "spook/settings/update",
      low_battery_level: 35,
    });
  });

  it("compares a save in line with what it saved, also once the page went", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state, holdSettingsUpdates } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    // 35 on its way, 20 typed back, and the page goes.
    const release = holdSettingsUpdates();
    await type(wrapper, "35");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await type(wrapper, "20");
    wrapper.unmount();
    release();
    await flushPromises();
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", low_battery_level: 35 },
      { type: "spook/settings/update", low_battery_level: 20 },
    ]);
    expect(state.settings.low_battery_level).toBe(20);
  });

  it("follows another administrator who puts the level back meanwhile", async () => {
    vi.useFakeTimers();
    const { hass, callWS, changeSettings, state } = homeAssistant();
    const answers = callWS.getMockImplementation()!;
    let first = true;
    callWS.mockImplementation(async (message) => {
      if (message.type !== "spook/settings/update" || !first) {
        return answers(message);
      }
      first = false;
      // 35 is saved, and before the answer arrives another administrator
      // puts back 20, the level this save started from.
      changeSettings({ low_battery_level: 35 });
      changeSettings({ low_battery_level: 20 });
      return { settings: { ...state.settings, low_battery_level: 35 } };
    });
    const { wrapper } = await mountPanel(hass, "/settings");

    await type(wrapper, "35");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();
    expect(field(wrapper).element.value).toBe("20");

    // And 35 again is a change once more, and saved.
    await type(wrapper, "35");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();
    expect(state.settings.low_battery_level).toBe(35);
  });

  it("lets a page opened again set back what a save before it is setting", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state, holdSettingsUpdates } = homeAssistant();
    const first = await mountPanel(hass, "/settings");

    // 35 is on its way when the page goes, and the page opened again still
    // shows 20: that is what Spook held when it opened.
    const release = holdSettingsUpdates();
    await type(first.wrapper, "35");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    first.wrapper.unmount();

    const again = await mountPanel(hass, "/settings");
    expect(field(again.wrapper).element.value).toBe("20");
    await type(again.wrapper, "40");
    await type(again.wrapper, "20");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    release();
    await flushPromises();
    await vi.advanceTimersByTimeAsync(0);
    await flushPromises();

    // 20 is meant: once 35 landed, it is a change, and saved after it.
    expect(updates(callWS).slice(-1)[0]).toEqual({
      type: "spook/settings/update",
      low_battery_level: 20,
    });
    expect(state.settings.low_battery_level).toBe(20);
    expect(field(again.wrapper).element.value).toBe("20");
  });

  it("sets back what a save before it sets, also with both pages gone", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state, holdSettingsUpdates } = homeAssistant();
    const first = await mountPanel(hass, "/settings");

    // 35 is on its way when the page goes. Opened again, 40 and back to 20,
    // and that page goes too, before 35 landed.
    const release = holdSettingsUpdates();
    await type(first.wrapper, "35");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    first.wrapper.unmount();

    const again = await mountPanel(hass, "/settings");
    await type(again.wrapper, "40");
    await type(again.wrapper, "20");
    again.wrapper.unmount();
    release();
    await flushPromises();
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();

    expect(updates(callWS).slice(-1)[0]).toEqual({
      type: "spook/settings/update",
      low_battery_level: 20,
    });
    expect(state.settings.low_battery_level).toBe(20);
  });

  it("keeps what a visit after it heard over the answer of a save before", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state, changeSettings } = homeAssistant();
    const answers = callWS.getMockImplementation()!;
    // The first save is answered only when the test says so, with 35, and
    // without an event: Spook took 35, and 45 after it.
    let answerFirst!: () => void;
    let first = true;
    callWS.mockImplementation(async (message) => {
      if (message.type !== "spook/settings/update" || !first) {
        return answers(message);
      }
      first = false;
      await new Promise<void>((resolve) => {
        answerFirst = resolve;
      });
      return { settings: { ...state.settings, low_battery_level: 35 } };
    });
    const visit = await mountPanel(hass, "/settings");

    // 35 is on its way when the page goes. Opened again, it hears another
    // administrator set 45, and only then the answer to 35 arrives.
    await type(visit.wrapper, "35");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    visit.wrapper.unmount();

    const again = await mountPanel(hass, "/settings");
    changeSettings({ low_battery_level: 45 });
    await flushPromises();
    answerFirst();
    await flushPromises();

    // 35 typed now is a change from 45, and saved.
    await type(again.wrapper, "35");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();

    expect(updates(callWS).slice(-1)[0]).toEqual({
      type: "spook/settings/update",
      low_battery_level: 35,
    });
    expect(updates(callWS)).toHaveLength(2);
  });

  it("counts a save made while the page does not listen", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state, settingsUnloaded } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    // The subscription is gone and waits to try again; a save of 35 goes
    // through meanwhile, and 20 is typed back right after.
    settingsUnloaded();
    await flushPromises();
    await type(wrapper, "35");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();
    expect(state.settings.low_battery_level).toBe(35);

    await type(wrapper, "20");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();

    expect(updates(callWS).slice(-1)[0]).toEqual({
      type: "spook/settings/update",
      low_battery_level: 20,
    });
    expect(state.settings.low_battery_level).toBe(20);
  });

  it("starts over after a reconnect", async () => {
    const { hass, followsSettings, settingsUnloaded } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");
    const ready = vi
      .mocked(hass.connection.addEventListener)
      .mock.calls.filter(([type]) => type === "ready")
      .map(([, callback]) => callback);

    // The subscription is gone, like one Home Assistant could not renew.
    settingsUnloaded();
    await flushPromises();
    expect(followsSettings()).toBe(false);

    for (const callback of ready) {
      callback();
    }
    await flushPromises();

    expect(followsSettings()).toBe(true);
    expect(field(wrapper).element.value).toBe("20");
  });

  it("follows a level set elsewhere, like in another tab", async () => {
    const { hass, changeSettings } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    changeSettings({ low_battery_level: 40 });
    await flushPromises();

    expect(field(wrapper).element.value).toBe("40");
  });

  it("says when Home Assistant refuses, and shows the level it goes by", async () => {
    vi.useFakeTimers();
    const { hass, state } = homeAssistant();
    state.refuseSettingsUpdate = { code: "unknown_error", message: "Nope" };
    const { wrapper } = await mountPanel(hass, "/settings");

    await type(wrapper, "35");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();

    expect(document.body.textContent).toContain(
      "<component.spook.config_panel.settings_page.own.refused>",
    );
    expect(field(wrapper).element.value).toBe("20");
  });

  it("keeps an edit made while Spook reloads, and saves it once it is back", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    state.refuseSettingsUpdate = { code: "not_loaded", message: "Reloading" };
    await type(wrapper, "35");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();

    // Not refused, only asked too early: no toast with its message, and 35
    // stays. Toasts of the tests before can still be up, so this looks for
    // its own message only.
    expect(document.body.textContent).not.toContain("Reloading");
    expect(field(wrapper).element.value).toBe("35");

    state.refuseSettingsUpdate = undefined;
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", low_battery_level: 35 },
      { type: "spook/settings/update", low_battery_level: 35 },
    ]);
    expect(state.settings.low_battery_level).toBe(35);
    expect(field(wrapper).element.value).toBe("35");
  });

  it("waits for a Spook that went, and follows again once it is back", async () => {
    vi.useFakeTimers();
    const { hass, settingsUnloaded, followsSettings } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    settingsUnloaded();
    await flushPromises();
    expect(wrapper.find("[data-own-settings] [data-problem]").text()).toContain(
      "settings_page.own.problems.not_loaded",
    );

    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(followsSettings()).toBe(true);
    expect(wrapper.find("[data-own-settings] [data-problem]").exists()).toBe(
      false,
    );
    expect(field(wrapper).element.value).toBe("20");
  });

  it("saves what was typed when the page goes, then stops following", async () => {
    vi.useFakeTimers();
    const { hass, callWS, followsSettings } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    await type(wrapper, "35");
    wrapper.unmount();
    await flushPromises();
    await vi.advanceTimersByTimeAsync(SAVE_AFTER * 2);

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", low_battery_level: 35 },
    ]);
    expect(followsSettings()).toBe(false);
  });
});

describe("the browser tab", () => {
  const title = (wrapper: VueWrapper) =>
    wrapper.find<HTMLInputElement>('[data-setting="browser_tab_title"] input');
  const ICON_ID = "0123456789abcdef0123456789abcdef";

  // The size `createImageBitmap` reads off an image, per test, or `null`
  // for one it cannot read. Not in happy-dom, which draws nothing.
  let bitmapSize: { width: number; height: number } | null = {
    width: 512,
    height: 512,
  };
  beforeEach(() => {
    bitmapSize = { width: 512, height: 512 };
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => {
        if (!bitmapSize) {
          throw new DOMException("The source image cannot be decoded.");
        }
        return { ...bitmapSize, close: () => undefined };
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** An image file of a type, this many bytes. */
  function image(name: string, type: string, size = 2048): File {
    return new File([new Uint8Array(size)], name, { type });
  }

  const iconInput = (wrapper: VueWrapper) =>
    wrapper.find<HTMLInputElement>(
      '[data-setting="browser_tab_icon"] input[type="file"]',
    );

  /** Selects a file in the icon's field, the way the file dialog does. */
  const pick = async (wrapper: VueWrapper, file: File) => {
    const input = iconInput(wrapper);
    Object.defineProperty(input.element, "files", {
      value: [file],
      configurable: true,
    });
    await input.trigger("change");
    await flushPromises();
  };

  /**
   * Types into a field, without leaving it. Not `setValue`: that sends a
   * `change` too, which is the field taking it.
   */
  const typeInto = async (input: ReturnType<typeof title>, value: string) => {
    input.element.value = value;
    await input.trigger("input");
  };

  /** Types into a field, and leaves it: the browser's `change`. */
  const enter = async (input: ReturnType<typeof title>, value: string) => {
    await typeInto(input, value);
    await input.trigger("change");
    await flushPromises();
  };

  it("shows Home Assistant's own while nothing is set", async () => {
    const { hass } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    expect(title(wrapper).element.value).toBe("");
    expect(title(wrapper).attributes("placeholder")).toBe("Home Assistant");
    expect(wrapper.find("[data-icon-preview]").exists()).toBe(false);
    expect(wrapper.find("[data-no-icon]").exists()).toBe(true);
    expect(wrapper.find("[data-icon-clear]").exists()).toBe(false);
  });

  it("saves a title once the field takes it, tidied", async () => {
    const { hass, callWS, state } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    await typeInto(title(wrapper), "  Beach house ");
    await flushPromises();
    // Not while it is typed.
    expect(updates(callWS)).toEqual([]);

    await title(wrapper).trigger("change");
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", browser_tab_title: "Beach house" },
    ]);
    expect(state.settings.browser_tab_title).toBe("Beach house");
    expect(title(wrapper).element.value).toBe("Beach house");
  });

  it("saves a title on Enter, without leaving the field", async () => {
    const { hass, callWS, state } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    await typeInto(title(wrapper), "Beach house");
    await title(wrapper).trigger("keydown", { key: "Enter" });
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", browser_tab_title: "Beach house" },
    ]);
    expect(state.settings.browser_tab_title).toBe("Beach house");

    // A browser that sends `change` on Enter as well: still one save.
    await title(wrapper).trigger("change");
    await flushPromises();

    expect(updates(callWS)).toHaveLength(1);
  });

  it("leaves Enter alone while a word is still being composed", async () => {
    const { hass, callWS } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    // Japanese, among others: Enter picks the characters, it is not the
    // title being done.
    await typeInto(title(wrapper), "ビーチ");
    await title(wrapper).trigger("keydown", {
      key: "Enter",
      isComposing: true,
    });
    await flushPromises();

    expect(updates(callWS)).toEqual([]);
  });

  it("tidies a title the way Spook does, not the way a browser does", async () => {
    const { hass, callWS, state } = homeAssistant();
    state.settings = { ...state.settings, browser_tab_title: "Beach house" };
    const { wrapper } = await mountPanel(hass, "/settings");

    // A browser's `trim()` leaves U+0085 on the end, Spook takes it off:
    // the same title, so nothing to save.
    await enter(title(wrapper), "Beach house\u0085");

    expect(updates(callWS)).toEqual([]);
    expect(title(wrapper).element.value).toBe("Beach house");

    await enter(title(wrapper), "Cabin\u0085");

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", browser_tab_title: "Cabin" },
    ]);
    expect(state.settings.browser_tab_title).toBe("Cabin");
    expect(title(wrapper).element.value).toBe("Cabin");
  });

  it("counts a title the way Spook does, an emoji as one", async () => {
    const { hass, callWS, state } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");
    // 64 characters to Spook, 65 to a browser.
    const longest = `${"a".repeat(63)}👻`;

    expect(title(wrapper).attributes("maxlength")).toBeUndefined();
    await enter(title(wrapper), longest);

    expect(state.settings.browser_tab_title).toBe(longest);
    expect(title(wrapper).element.value).toBe(longest);

    // One more is too long, and Spook says so.
    await enter(title(wrapper), `${longest}a`);

    expect(updates(callWS)).toHaveLength(2);
    expect(state.settings.browser_tab_title).toBe(longest);
    expect(document.body.textContent).toContain(
      "A title is 64 characters at most",
    );
  });

  it("hands Spook a title it refuses, never clears the one it has", async () => {
    const { hass, callWS, state } = homeAssistant();
    state.settings = { ...state.settings, browser_tab_title: "Cabin" };
    const { wrapper } = await mountPanel(hass, "/settings");

    // A browser's `trim()` takes U+FEFF off, which leaves nothing: unset.
    // Spook keeps it, and refuses it as no plain text.
    await enter(title(wrapper), "\ufeff");

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", browser_tab_title: "\ufeff" },
    ]);
    expect(state.settings.browser_tab_title).toBe("Cabin");
    expect(title(wrapper).element.value).toBe("Cabin");
    expect(document.body.textContent).toContain(
      "A title is one line of plain text",
    );
  });

  it("shows the newest title Spook holds after it refuses one", async () => {
    const { hass, state, holdSettingsUpdates, settingsUnloaded } =
      homeAssistant();
    state.settings = { ...state.settings, browser_tab_title: "Beach house" };
    const first = await mountPanel(hass, "/settings");

    // Cabin is on its way when the page goes. Opened again, the page still
    // hears Beach house, and then loses its subscription: Cabin is only in
    // the answer, which this row never hears of.
    const release = holdSettingsUpdates();
    await enter(title(first.wrapper), "Cabin");
    first.wrapper.unmount();
    const { wrapper } = await mountPanel(hass, "/settings");
    expect(title(wrapper).element.value).toBe("Beach house");
    settingsUnloaded();
    await flushPromises();
    release();
    await flushPromises();
    expect(state.settings.browser_tab_title).toBe("Cabin");

    await enter(title(wrapper), "a".repeat(65));

    expect(document.body.textContent).toContain(
      "A title is 64 characters at most",
    );
    expect(title(wrapper).element.value).toBe("Cabin");
  });

  it("unsets a title left empty", async () => {
    const { hass, callWS, state } = homeAssistant();
    state.settings = { ...state.settings, browser_tab_title: "Beach house" };
    const { wrapper } = await mountPanel(hass, "/settings");
    expect(title(wrapper).element.value).toBe("Beach house");

    await enter(title(wrapper), "   ");

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", browser_tab_title: null },
    ]);
    expect(title(wrapper).element.value).toBe("");
  });

  it("saves nothing for a field left as it was", async () => {
    const { hass, callWS, state } = homeAssistant();
    state.settings = { ...state.settings, browser_tab_title: "Beach house" };
    const { wrapper } = await mountPanel(hass, "/settings");

    await enter(title(wrapper), "Beach house ");

    expect(updates(callWS)).toEqual([]);
  });

  it("uploads an icon, sets it, and shows it", async () => {
    const { hass, callWS, state, fetchWithAuth } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    await pick(wrapper, image("tab.png", "image/png"));

    // Uploaded through Spook, so Spook knows it is its own.
    expect(fetchWithAuth).toHaveBeenCalledWith(
      "/api/spook/browser_tab/icon",
      expect.objectContaining({ method: "POST" }),
    );
    const [imageId] = Object.keys(state.images);
    expect(state.images[imageId]).toEqual({
      name: "spook-browser-tab-icon",
      content_type: "image/png",
    });
    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", browser_tab_icon: imageId },
    ]);
    expect(wrapper.find("[data-icon-preview]").attributes("src")).toBe(
      `/api/image/serve/${imageId}/256x256`,
    );
  });

  it.each([
    [
      "a type Home Assistant does not take",
      "wrong_type",
      image("tab.svg", "image/svg+xml"),
    ],
    [
      "a file that is too large",
      "too_large",
      image("tab.png", "image/png", 10 * 1024 * 1024 + 1),
    ],
    [
      "an image that is not square",
      "wrong_shape",
      image("tab.png", "image/png"),
      { width: 512, height: 256 },
    ],
    [
      "an image that is too small",
      "wrong_shape",
      image("tab.png", "image/png"),
      { width: 256, height: 256 },
    ],
    [
      "an image the browser cannot read",
      "unreadable",
      image("tab.png", "image/png"),
      null,
    ],
  ])(
    "refuses %s before uploading it",
    async (_what, reason, file, size = { width: 512, height: 512 }) => {
      bitmapSize = size;
      const { hass, callWS, fetchWithAuth } = homeAssistant();
      const { wrapper } = await mountPanel(hass, "/settings");

      await pick(wrapper, file);

      expect(fetchWithAuth).not.toHaveBeenCalled();
      expect(updates(callWS)).toEqual([]);
      expect(document.body.textContent).toContain(
        `<component.spook.config_panel.settings_page.browser_tab.icon.${reason}>`,
      );
    },
  );

  it("deletes an upload Spook refuses, and says why", async () => {
    const { hass, callWS, state } = homeAssistant();
    state.refuseSettingsUpdate = {
      code: "not_found",
      message: "There is no icon uploaded in Spook's panel",
    };
    const { wrapper } = await mountPanel(hass, "/settings");

    await pick(wrapper, image("tab.png", "image/png"));

    // Uploaded once more, in case a start tidied the first away. No more.
    expect(updates(callWS)).toHaveLength(2);
    expect(state.images).toEqual({});
    expect(document.body.textContent).toContain(
      "There is no icon uploaded in Spook's panel",
    );
    expect(wrapper.find("[data-icon-preview]").exists()).toBe(false);
  });

  it("uploads an icon again once, when a start of Spook tidied it away", async () => {
    const { hass, callWS, state } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    // The first is gone by the time it is set: Spook started in between.
    const answer = callWS.getMockImplementation()!;
    let started = false;
    callWS.mockImplementation(async (message) => {
      if (message.type === "spook/settings/update" && !started) {
        started = true;
        delete state.images[message.browser_tab_icon as string];
        throw { code: "not_found", message: "No icon" };
      }
      return answer(message);
    });

    await pick(wrapper, image("tab.png", "image/png"));

    // Uploaded again, not the first one asked for twice.
    const [imageId] = Object.keys(state.images);
    const [tidiedAway, again] = updates(callWS);
    expect(Object.keys(state.images)).toHaveLength(1);
    expect(tidiedAway.browser_tab_icon).not.toBe(imageId);
    expect(again).toEqual({
      type: "spook/settings/update",
      browser_tab_icon: imageId,
    });
    expect(updates(callWS)).toHaveLength(2);
    expect(state.settings.browser_tab_icon).toBe(imageId);
    expect(document.body.textContent).not.toContain("No icon");
  });

  it("sets nothing when Home Assistant does not take the upload", async () => {
    const { hass, callWS, state } = homeAssistant();
    state.refuseUpload = 413;
    const { wrapper } = await mountPanel(hass, "/settings");

    await pick(wrapper, image("tab.png", "image/png"));

    expect(updates(callWS)).toEqual([]);
    expect(document.body.textContent).toContain("413");
  });

  it("says why Spook did not take the upload, in Spook's words", async () => {
    const { hass, callWS, state } = homeAssistant();
    state.refuseUpload = 400;
    state.refuseUploadMessage =
      "An icon is a PNG, JPEG or GIF image, and named as one";
    const { wrapper } = await mountPanel(hass, "/settings");

    await pick(wrapper, image("tab.png", "image/png"));

    expect(updates(callWS)).toEqual([]);
    expect(document.body.textContent).toContain(
      "An icon is a PNG, JPEG or GIF image, and named as one",
    );
    expect(document.body.textContent).not.toContain("400");
  });

  it("says Spook is restarting when it refuses an upload while it reloads", async () => {
    const { hass, callWS, state } = homeAssistant();
    state.refuseUpload = 503;
    state.refuseUploadMessage = "Spook is not set up";
    const { wrapper } = await mountPanel(hass, "/settings");

    await pick(wrapper, image("tab.png", "image/png"));

    expect(updates(callWS)).toEqual([]);
    expect(document.body.textContent).toContain(
      "<component.spook.config_panel.settings_page.browser_tab.icon.restarting>",
    );
    expect(document.body.textContent).not.toContain("Spook is not set up");
  });

  it("clears the icon", async () => {
    const { hass, callWS, state } = homeAssistant();
    state.settings = { ...state.settings, browser_tab_icon: ICON_ID };
    const { wrapper } = await mountPanel(hass, "/settings");
    expect(wrapper.find("[data-icon-preview]").attributes("src")).toBe(
      `/api/image/serve/${ICON_ID}/256x256`,
    );

    await wrapper.find("[data-icon-clear]").trigger("click");
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", browser_tab_icon: null },
    ]);
    expect(wrapper.find("[data-icon-preview]").exists()).toBe(false);
    expect(wrapper.find("[data-icon-clear]").exists()).toBe(false);
  });

  it("uploads an icon again once Spook is back, when it reloads", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    state.refuseSettingsUpdate = { code: "not_loaded", message: "Reloading" };
    await pick(wrapper, image("tab.png", "image/png"));

    // Spook's start deletes an upload that is not set, so this one goes.
    expect(state.images).toEqual({});
    expect(document.body.textContent).not.toContain("Reloading");
    expect(
      wrapper.find('[data-setting="browser_tab_icon"] [data-saving]').classes(),
    ).not.toContain("invisible");

    state.refuseSettingsUpdate = undefined;
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    const [imageId] = Object.keys(state.images);
    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", browser_tab_icon: expect.any(String) },
      { type: "spook/settings/update", browser_tab_icon: imageId },
    ]);
    expect(wrapper.find("[data-icon-preview]").attributes("src")).toBe(
      `/api/image/serve/${imageId}/256x256`,
    );
  });

  it("keeps the upload when the reply to setting it is lost", async () => {
    const { hass, callWS, state } = homeAssistant();
    // What the connection rejects with once it drops: no answer at all.
    state.refuseSettingsUpdate = { code: 3, message: "Connection lost" };
    const { wrapper } = await mountPanel(hass, "/settings");

    await pick(wrapper, image("tab.png", "image/png"));

    // Spook may have saved it right before. Its next start tidies it if not.
    expect(Object.keys(state.images)).toHaveLength(1);
    expect(updates(callWS)).toHaveLength(1);
    expect(document.body.textContent).toContain("Connection lost");
  });

  it("empties the field after every try, so the same file can go again", async () => {
    const { hass, state } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    // What the field is set to. A browser keeps the file it had, and fires
    // no change for that same file selected again.
    const values: string[] = [];
    Object.defineProperty(iconInput(wrapper).element, "value", {
      get: () => values[values.length - 1] ?? "",
      set: (value: string) => values.push(value),
      configurable: true,
    });

    bitmapSize = { width: 512, height: 256 };
    await pick(wrapper, image("tab.png", "image/png"));
    expect(values).toEqual([""]);

    bitmapSize = { width: 512, height: 512 };
    await pick(wrapper, image("tab.png", "image/png"));
    expect(values).toEqual(["", ""]);
    expect(Object.keys(state.images)).toHaveLength(1);
  });

  it("lets no upload of a page that was left set the icon", async () => {
    const { hass, callWS, state, fetchWithAuth } = homeAssistant();

    // The first upload takes its time, and goes on once the page is left.
    const answer = fetchWithAuth.getMockImplementation()!;
    let finish!: () => void;
    const slow = new Promise<void>((resolve) => {
      finish = resolve;
    });
    fetchWithAuth.mockImplementationOnce(async (path, init) => {
      await slow;
      return answer(path, init);
    });

    const first = await mountPanel(hass, "/settings");
    await pick(first.wrapper, image("old.png", "image/png"));
    first.wrapper.unmount();

    // Back on the page, another icon.
    const second = await mountPanel(hass, "/settings");
    await pick(second.wrapper, image("new.png", "image/png"));
    const [newer] = Object.keys(state.images);
    expect(state.settings.browser_tab_icon).toBe(newer);

    finish();
    await flushPromises();

    // The late one is not set, and deleted again: nobody needs it.
    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", browser_tab_icon: newer },
    ]);
    expect(Object.keys(state.images)).toEqual([newer]);
    expect(state.settings.browser_tab_icon).toBe(newer);
  });

  it("sends an icon waiting for Spook right away when the page is left", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    state.refuseSettingsUpdate = { code: "not_loaded", message: "Reloading" };
    await pick(wrapper, image("tab.png", "image/png"));
    state.refuseSettingsUpdate = undefined;

    // Not after the wait: the page is gone, and the icon still meant.
    wrapper.unmount();
    await flushPromises();

    const [imageId] = Object.keys(state.images);
    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", browser_tab_icon: expect.any(String) },
      { type: "spook/settings/update", browser_tab_icon: imageId },
    ]);
    expect(state.settings.browser_tab_icon).toBe(imageId);

    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();
    expect(updates(callWS)).toHaveLength(2);
  });

  it("sends an icon waiting for Spook once more when the page is left, no more", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    state.refuseSettingsUpdate = { code: "not_loaded", message: "Reloading" };
    await pick(wrapper, image("tab.png", "image/png"));

    wrapper.unmount();
    await flushPromises();
    await vi.advanceTimersByTimeAsync(RETRY_AFTER * 3);
    await flushPromises();

    // Refused again: deleted, like the first, and not asked a third time.
    expect(updates(callWS)).toHaveLength(2);
    expect(state.images).toEqual({});
    expect(state.settings.browser_tab_icon).toBeNull();
  });

  it("clears the icon once Spook is back, when it reloads", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state } = homeAssistant();
    state.settings = { ...state.settings, browser_tab_icon: ICON_ID };
    const { wrapper } = await mountPanel(hass, "/settings");

    state.refuseSettingsUpdate = { code: "not_loaded", message: "Reloading" };
    await wrapper.find("[data-icon-clear]").trigger("click");
    await flushPromises();
    expect(document.body.textContent).not.toContain("Reloading");

    state.refuseSettingsUpdate = undefined;
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", browser_tab_icon: null },
      { type: "spook/settings/update", browser_tab_icon: null },
    ]);
    expect(wrapper.find("[data-icon-preview]").exists()).toBe(false);
  });

  it("follows a title set elsewhere, like in another tab", async () => {
    const { hass, changeSettings } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    changeSettings({ browser_tab_title: "Cabin" });
    await flushPromises();

    expect(title(wrapper).element.value).toBe("Cabin");
  });

  it("keeps a title that is typed over one set elsewhere", async () => {
    const { hass, changeSettings } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    await typeInto(title(wrapper), "Beach");
    changeSettings({ browser_tab_title: "Cabin" });
    await flushPromises();

    expect(title(wrapper).element.value).toBe("Beach");
  });

  it("saves a title refused while Spook reloads once it is back", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    state.refuseSettingsUpdate = { code: "not_loaded", message: "Reloading" };
    await enter(title(wrapper), "Beach house");
    expect(title(wrapper).element.value).toBe("Beach house");

    state.refuseSettingsUpdate = undefined;
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", browser_tab_title: "Beach house" },
      { type: "spook/settings/update", browser_tab_title: "Beach house" },
    ]);
  });

  it("shows a title typed again that a save before it already set", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state, holdSettingsUpdates, settingsUnloaded } =
      homeAssistant();
    const first = await mountPanel(hass, "/settings");

    // Cabin is on its way when the page goes. Opened again, the page stops
    // hearing Spook before Cabin lands: only the answer tells it.
    const release = holdSettingsUpdates();
    await enter(title(first.wrapper), "Cabin");
    first.wrapper.unmount();
    const again = await mountPanel(hass, "/settings");
    settingsUnloaded();
    await flushPromises();
    release();
    await flushPromises();
    expect(state.settings.browser_tab_title).toBe("Cabin");

    // Cabin once more is no change, and the field keeps showing it.
    await enter(title(again.wrapper), "Cabin");

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", browser_tab_title: "Cabin" },
    ]);
    expect(title(again.wrapper).element.value).toBe("Cabin");
  });

  it("never lets a retry save a title that is still being typed", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    state.refuseSettingsUpdate = { code: "not_loaded", message: "Reloading" };
    await enter(title(wrapper), "Beach house");
    state.refuseSettingsUpdate = undefined;

    // Typing again before the retry: the field has not taken it yet.
    await typeInto(title(wrapper), "Cab");
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", browser_tab_title: "Beach house" },
    ]);
    expect(state.settings.browser_tab_title).toBeNull();
    expect(title(wrapper).element.value).toBe("Cab");

    // Until it does.
    await enter(title(wrapper), "Cabin");
    expect(state.settings.browser_tab_title).toBe("Cabin");
  });

  it("saves what was typed when the page goes", async () => {
    const { hass, callWS } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    await typeInto(title(wrapper), "Beach house");
    wrapper.unmount();
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", browser_tab_title: "Beach house" },
    ]);
  });
});
