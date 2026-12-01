import { flushPromises, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SAVE_AFTER } from "../src/composables/settings";
import { RETRY_AFTER } from "../src/composables/rules";
import { homeAssistant, mountPanel } from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
});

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

describe("the low battery level", () => {
  it("shows the level Spook goes by", async () => {
    const { hass, state } = homeAssistant();
    state.settings = { low_battery_level: 25 };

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

  it("saves what is typed without leaving the field", async () => {
    vi.useFakeTimers();
    const { hass, callWS } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    // Typed, still in the field: no Enter, no blur.
    await field(wrapper).setValue("35");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", low_battery_level: 35 },
    ]);
  });

  it("saves nothing when what was typed is cleared again in the field", async () => {
    vi.useFakeTimers();
    const { hass, callWS } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    // 35, then cleared, all without leaving the field.
    await field(wrapper).setValue("35");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER / 2);
    await field(wrapper).setValue("");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER * 2);
    await flushPromises();

    expect(updates(callWS)).toEqual([]);
  });

  it("calls off a save in line when the field is cleared", async () => {
    vi.useFakeTimers();
    const { hass, callWS, state, holdSettingsUpdates } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    // 35 is on its way, 40 waits in line behind it, then the field is
    // cleared without leaving it.
    const release = holdSettingsUpdates();
    await field(wrapper).setValue("35");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await field(wrapper).setValue("40");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await field(wrapper).setValue("");
    release();
    await flushPromises();
    await vi.advanceTimersByTimeAsync(SAVE_AFTER * 2);
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", low_battery_level: 35 },
    ]);
    expect(state.settings.low_battery_level).toBe(35);
  });

  it("saves a level typed away and back again in the field", async () => {
    vi.useFakeTimers();
    const { hass, callWS } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    // 35, cleared, 35 again, all without leaving the field.
    await field(wrapper).setValue("35");
    await field(wrapper).setValue("");
    await field(wrapper).setValue("35");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/settings/update", low_battery_level: 35 },
    ]);
  });

  it("keeps a newer change of another administrator over its own answer", async () => {
    vi.useFakeTimers();
    const { hass, callWS, changeSettings } = homeAssistant();
    const answers = callWS.getMockImplementation()!;
    callWS.mockImplementation(async (message) => {
      if (message.type !== "spook/settings/update") {
        return answers(message);
      }
      // Home Assistant sends the answer and a newer event in one go, and
      // the event is handled first.
      changeSettings({ low_battery_level: 45 });
      return { settings: { low_battery_level: 35 } };
    });
    const { wrapper } = await mountPanel(hass, "/settings");

    await type(wrapper, "35");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER);
    await flushPromises();

    expect(field(wrapper).element.value).toBe("45");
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
      "<component.spook.config_panel.settings_page.batteries.refused>",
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
    expect(wrapper.find("[data-batteries] [data-problem]").text()).toContain(
      "settings_page.batteries.problems.not_loaded",
    );

    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(followsSettings()).toBe(true);
    expect(wrapper.find("[data-batteries] [data-problem]").exists()).toBe(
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
