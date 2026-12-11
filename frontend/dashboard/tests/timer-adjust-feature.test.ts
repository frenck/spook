import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HassEntity, HomeAssistant } from "@spook/shared/hass";
import { fakeHass } from "../../shared/tests/fake-hass";
import definition from "../src/elements/timer-adjust-feature";
import { register } from "../src/registration";

const TAG = "spook-timer-adjust-feature";
const ENTITY_ID = "timer.tea";

// What a feature element is to the tile card that holds it.
type FeatureElement = HTMLElement & {
  hass?: HomeAssistant;
  context?: { entity_id?: string; area_id?: string };
  setConfig(config: Record<string, unknown>): void;
  updateComplete: Promise<boolean>;
};

/** A timer of ten minutes, with this many seconds left while it runs. */
const tea = (state: string, left = 300): HassEntity => ({
  entity_id: ENTITY_ID,
  state,
  attributes: {
    duration: "0:10:00",
    remaining: state === "idle" ? undefined : "0:10:00",
    ...(state === "active"
      ? { finishes_at: new Date(Date.now() + left * 1000).toISOString() }
      : {}),
  },
  last_changed: "",
  last_updated: "",
});

const hassWith = (stateObj: HassEntity, version = "2026.12.0") =>
  fakeHass({
    states: { [ENTITY_ID]: stateObj },
    config: { time_zone: "Europe/Amsterdam", version },
    callService: vi.fn().mockResolvedValue({}),
  });

/** Puts the feature on a page, the way the tile card does. */
const show = async (
  hass: HomeAssistant,
  config: Record<string, unknown> = {},
): Promise<FeatureElement> => {
  const element = document.createElement(TAG) as FeatureElement;
  element.setConfig({ type: `custom:${TAG}`, ...config });
  element.hass = hass;
  element.context = { entity_id: ENTITY_ID };
  document.body.append(element);
  await element.updateComplete;
  return element;
};

const buttons = (element: FeatureElement) => [
  ...element.shadowRoot!.querySelectorAll("button"),
];

const texts = (element: FeatureElement) =>
  buttons(element).map((button) =>
    button.querySelector(".text")!.textContent!.trim(),
  );

const offs = (element: FeatureElement) =>
  buttons(element).map((button) => button.disabled);

beforeAll(() => {
  register(definition);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("in the features editor", () => {
  it("is listed with the tag the naming rule asks for", () => {
    expect(window.customCardFeatures).toContainEqual(
      expect.objectContaining({ type: TAG, configurable: true }),
    );
  });

  it("is offered for a timer, and for nothing else", () => {
    const hass = fakeHass({
      states: {
        [ENTITY_ID]: tea("idle"),
        "light.porch": { ...tea("on"), entity_id: "light.porch" },
      },
    });
    const isSupported = definition.isSupported!;

    expect(isSupported(hass, { entity_id: ENTITY_ID })).toBe(true);
    expect(isSupported(hass, { entity_id: "light.porch" })).toBe(false);
    expect(isSupported(hass, { entity_id: "timer.gone" })).toBe(false);
    // The area card hands its features an area, not an entity.
    expect(isSupported(hass, { area_id: "kitchen" })).toBe(false);
  });

  it("starts with the default buttons, under the type a dashboard uses", () => {
    const element = customElements.get(TAG) as unknown as {
      getStubConfig(): Record<string, unknown>;
    };

    expect(element.getStubConfig()).toEqual({
      type: `custom:${TAG}`,
      adjustments: ["-00:01:00", "00:01:00", "00:05:00"],
    });
  });

  it("has a form, labelled with Spook's own strings", () => {
    const element = customElements.get(TAG) as unknown as {
      getConfigForm(): {
        schema: { name: string; selector: { select: { options: unknown } } }[];
        computeLabel(schema: { name: string }, localize: unknown): string;
      };
    };
    const form = element.getConfigForm();
    const localize = vi.fn((key: string) => `<${key}>`);

    expect(form.schema.map((field) => field.name)).toEqual([
      "adjustments",
      "show_end_time",
    ]);
    // Home Assistant draws a missing boolean as off: the default keeps the
    // switch in line with the end time a new feature shows.
    expect(form.schema[1]).toMatchObject({ default: true });
    expect(form.schema[0].selector.select.options).toContainEqual({
      value: "-00:01:00",
      label: "-1 minute",
    });
    expect(form.computeLabel({ name: "adjustments" }, localize)).toBe(
      "<component.spook.config_panel.timer_adjust_feature.editor.adjustments.name>",
    );
  });
});

describe("on a tile", () => {
  it("shows the buttons, most taken off first", async () => {
    const element = await show(hassWith(tea("active")));

    expect(texts(element)).toEqual(["-1 min", "+1 min", "+5 min"]);
    expect(offs(element)).toEqual([false, false, false]);
  });

  it("says what a button does", async () => {
    const hass = hassWith(tea("active"));
    await show(hass);

    expect(hass.localize).toHaveBeenCalledWith(
      "component.spook.config_panel.timer_adjust_feature.take_off",
      { duration: "1 minute" },
    );
    expect(hass.localize).toHaveBeenCalledWith(
      "component.spook.config_panel.timer_adjust_feature.add",
      { duration: "5 minutes" },
    );
  });

  it("changes the timer with what the button says", async () => {
    const hass = hassWith(tea("active"));
    const element = await show(hass);

    buttons(element)[0].click();

    expect(hass.callService).toHaveBeenCalledWith(
      "timer",
      "change",
      { duration: "-00:01:00" },
      { entity_id: ENTITY_ID },
    );
  });

  it("does not tap the tile under it", async () => {
    const element = await show(hassWith(tea("active")));
    const tapped = vi.fn();
    document.body.addEventListener("click", tapped);

    buttons(element)[1].click();
    document.body.removeEventListener("click", tapped);

    expect(tapped).not.toHaveBeenCalled();
  });

  it("is off while the timer is paused or idle, and says why", async () => {
    for (const state of ["paused", "idle"]) {
      const element = await show(hassWith(tea(state)));

      expect(offs(element)).toEqual([true, true, true]);
      expect(buttons(element)[0].title).toBe(
        "<component.spook.config_panel.timer_adjust_feature.refused.not_running>",
      );
    }
  });

  it("is off while the timer is unavailable", async () => {
    const element = await show(hassWith(tea("unavailable")));

    expect(offs(element)).toEqual([true, true, true]);
  });

  it("does not take off more than is left", async () => {
    const element = await show(hassWith(tea("active", 45)));

    expect(offs(element)).toEqual([true, false, false]);
    expect(buttons(element)[0].title).toBe(
      "<component.spook.config_panel.timer_adjust_feature.refused.too_little_left>",
    );
  });

  it("adds only what ran already, before 2026.12", async () => {
    // Ten minutes, three gone: one minute fits, five do not.
    const element = await show(hassWith(tea("active", 420), "2026.11.3"));

    expect(offs(element)).toEqual([false, false, true]);
    expect(buttons(element)[2].title).toBe(
      "<component.spook.config_panel.timer_adjust_feature.refused.beyond_duration>",
    );
  });

  it("turns a button off the moment too little is left, by itself", async () => {
    vi.useFakeTimers();
    const element = await show(hassWith(tea("active", 70)));
    expect(offs(element)[0]).toBe(false);

    await vi.advanceTimersByTimeAsync(10_100);
    await element.updateComplete;

    expect(offs(element)[0]).toBe(true);
  });

  it("does not take off a minute pressed after the cutoff, before the redraw", async () => {
    vi.useFakeTimers();
    const hass = hassWith(tea("active", 70));
    const element = await show(hass);
    expect(offs(element)[0]).toBe(false);

    // The clock moves past the cutoff, the look planned for it has not run.
    vi.setSystemTime(Date.now() + 10_020);
    buttons(element)[0].click();
    await element.updateComplete;

    expect(hass.callService).not.toHaveBeenCalled();
    expect(offs(element)[0]).toBe(true);
  });

  it("catches up with a cutoff that passed while it was drawing", async () => {
    vi.useFakeTimers();
    const stateObj = tea("active", 70);
    const drawnAt = Date.now();
    let calls = 0;
    // The first reading is the drawing's, every one after it is 11 seconds
    // on: past the cutoff of -1 min, 10 seconds away.
    vi.spyOn(Date, "now").mockImplementation(() =>
      calls++ === 0 ? drawnAt : drawnAt + 11_000,
    );
    const element = await show(hassWith(stateObj));
    expect(offs(element)[0]).toBe(false);

    await vi.advanceTimersByTimeAsync(100);
    await element.updateComplete;

    expect(offs(element)[0]).toBe(true);
  });

  it("counts a minute on its way off for the next press", async () => {
    const stateObj = tea("active", 100);
    const hass = hassWith(stateObj);
    const element = await show(hass);

    buttons(element)[0].click();
    await element.updateComplete;

    // 40 seconds left once that one lands: a second would finish it.
    expect(offs(element)[0]).toBe(true);
    buttons(element)[0].click();
    expect(hass.callService).toHaveBeenCalledTimes(1);

    // The state with the minute off in it, and somebody's +30 s after it:
    // what was on its way is in there, and counts no more.
    const changed = {
      ...stateObj,
      attributes: {
        ...stateObj.attributes,
        finishes_at: new Date(Date.now() + 70_000).toISOString(),
      },
    };
    element.hass = { ...hass, states: { [ENTITY_ID]: changed } };
    await element.updateComplete;

    expect(offs(element)[0]).toBe(false);
  });

  it("sends one change at a time, each judged by the state before it", async () => {
    const stateObj = tea("active", 170);
    const hass = hassWith(stateObj);
    const element = await show(hass);
    const withLeft = (seconds: number) => ({
      ...hass,
      states: {
        [ENTITY_ID]: {
          ...stateObj,
          attributes: {
            ...stateObj.attributes,
            finishes_at: new Date(Date.now() + seconds * 1000).toISOString(),
          },
        },
      },
    });

    buttons(element)[0].click();
    await element.updateComplete;
    buttons(element)[0].click();
    await element.updateComplete;

    // The second waits for the first, and a third would leave 50 seconds.
    expect(hass.callService).toHaveBeenCalledTimes(1);
    expect(offs(element)[0]).toBe(true);

    element.hass = withLeft(110);
    await element.updateComplete;

    expect(hass.callService).toHaveBeenCalledTimes(2);
    expect(offs(element)[0]).toBe(true);
  });

  it("drops a waiting press that would finish the timer by its turn", async () => {
    const stateObj = tea("active", 170);
    const hass = hassWith(stateObj);
    const element = await show(hass);

    buttons(element)[0].click();
    await element.updateComplete;
    buttons(element)[0].click();
    await element.updateComplete;

    // Somebody else took off a minute too, in the meantime.
    element.hass = {
      ...hass,
      states: {
        [ENTITY_ID]: {
          ...stateObj,
          attributes: {
            ...stateObj.attributes,
            finishes_at: new Date(Date.now() + 50_000).toISOString(),
          },
        },
      },
    };
    await element.updateComplete;

    expect(hass.callService).toHaveBeenCalledTimes(1);
  });

  it("keeps the line waiting until the change shows, however long", async () => {
    vi.useFakeTimers();
    const stateObj = tea("active", 122);
    const hass = hassWith(stateObj);
    const element = await show(hass);

    buttons(element)[0].click();
    await element.updateComplete;
    buttons(element)[1].click();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(hass.callService).toHaveBeenCalledTimes(1);

    element.hass = {
      ...hass,
      states: {
        [ENTITY_ID]: {
          ...stateObj,
          attributes: {
            ...stateObj.attributes,
            finishes_at: new Date(Date.now() + 2_000).toISOString(),
          },
        },
      },
    };
    await element.updateComplete;
    expect(hass.callService).toHaveBeenCalledTimes(2);
  });

  it("turns -1 min off in time while a minute is on its way off", async () => {
    vi.useFakeTimers();
    const element = await show(hassWith(tea("active", 122)));

    buttons(element)[0].click();
    await element.updateComplete;
    // 62 seconds once that one lands: on, for two seconds more.
    expect(offs(element)[0]).toBe(false);

    await vi.advanceTimersByTimeAsync(2_100);
    await element.updateComplete;

    expect(offs(element)[0]).toBe(true);
  });

  it("forgets what waits in line when the tile shows another timer", async () => {
    const hass = hassWith(tea("active", 300));
    hass.states["timer.pasta"] = {
      ...tea("active", 400),
      entity_id: "timer.pasta",
    };
    const element = await show(hass);

    buttons(element)[2].click();
    await element.updateComplete;
    buttons(element)[2].click();
    await element.updateComplete;

    element.context = { entity_id: "timer.pasta" };
    element.hass = { ...hass };
    await element.updateComplete;

    // Only the first, to the tea: the second was meant for it too.
    expect(hass.callService).toHaveBeenCalledTimes(1);
    expect(hass.callService).toHaveBeenCalledWith(
      "timer",
      "change",
      { duration: "00:05:00" },
      { entity_id: ENTITY_ID },
    );
  });

  it("still counts a change on its way after being put back on the page", async () => {
    const hass = hassWith(tea("active", 100));
    const element = await show(hass);

    buttons(element)[0].click();
    await element.updateComplete;
    element.remove();
    document.body.append(element);
    await element.updateComplete;

    // 40 seconds once the first lands: a second would finish the timer.
    expect(offs(element)[0]).toBe(true);
  });

  it("keeps counting a change on its way when the context is new but the timer is not", async () => {
    const hass = hassWith(tea("active", 100));
    const element = await show(hass);

    buttons(element)[0].click();
    await element.updateComplete;
    element.context = { entity_id: ENTITY_ID };
    await element.updateComplete;

    expect(offs(element)[0]).toBe(true);
  });

  it("gives a minute back that Home Assistant refused", async () => {
    const hass = hassWith(tea("active", 100));
    hass.callService = vi.fn().mockRejectedValue(new Error("refused"));
    const element = await show(hass);

    buttons(element)[0].click();
    await element.updateComplete;
    await new Promise((resolve) => setTimeout(resolve));
    await element.updateComplete;

    expect(offs(element)[0]).toBe(false);
  });

  it("asks for its strings again after they failed to load", async () => {
    const hass = hassWith(tea("active"));
    hass.loadBackendTranslation = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(hass.localize);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const element = await show(hass);
    await new Promise((resolve) => setTimeout(resolve));

    element.hass = { ...hass };
    await element.updateComplete;

    expect(hass.loadBackendTranslation).toHaveBeenCalledTimes(2);
  });

  it("stops looking once it is off the page", async () => {
    vi.useFakeTimers();
    const element = await show(hassWith(tea("active", 70)));
    expect(vi.getTimerCount()).toBe(1);

    element.remove();

    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not look again while the timer stands still", async () => {
    vi.useFakeTimers();
    await show(hassWith(tea("paused")));

    expect(vi.getTimerCount()).toBe(0);
  });

  it("shows nothing on what is not a timer", async () => {
    const hass = fakeHass({
      states: { "light.porch": { ...tea("on"), entity_id: "light.porch" } },
    });
    const element = document.createElement(TAG) as FeatureElement;
    element.setConfig({ type: `custom:${TAG}` });
    element.hass = hass;
    element.context = { entity_id: "light.porch" };
    document.body.append(element);
    await element.updateComplete;

    expect(buttons(element)).toEqual([]);
  });
});

describe("the end time", () => {
  // 13:30 in UTC is 14:30 in Amsterdam, in November.
  const NOW = new Date("2026-11-28T09:00:00Z");

  /** A running tea that ends at this moment, in this person's locale. */
  const endingAt = (
    finishesAt: string,
    locale: Partial<HomeAssistant["locale"]> = {},
  ) => {
    const hass = hassWith({
      ...tea("active"),
      attributes: { ...tea("active").attributes, finishes_at: finishesAt },
    });
    hass.locale = {
      language: "en-GB",
      time_format: "24",
      time_zone: "server",
      ...locale,
    };
    return hass;
  };

  const endsAt = (element: FeatureElement) =>
    element.shadowRoot!.querySelector(".ends-at");

  const endTime = (element: FeatureElement) =>
    endsAt(element)?.querySelector(".narrow")?.textContent?.trim();

  it("says when a running timer ends, next to the buttons", async () => {
    vi.useFakeTimers({ now: NOW });
    const hass = endingAt("2026-11-28T13:30:00Z");
    const element = await show(hass);

    expect(endTime(element)).toBe("14:30");
    expect(endsAt(element)!.getAttribute("datetime")).toBe(
      "2026-11-28T13:30:00Z",
    );
    expect(hass.localize).toHaveBeenCalledWith(
      "component.spook.config_panel.timer_adjust_feature.ends_at",
      { time: "14:30" },
    );
  });

  it("follows the 12 or 24 hours the person picked", async () => {
    vi.useFakeTimers({ now: NOW });

    const twelve = await show(
      endingAt("2026-11-28T13:30:00Z", { time_format: "12" }),
    );
    expect(endTime(twelve)).toMatch(/^2:30\spm$/i);

    const twentyFour = await show(
      endingAt("2026-11-28T13:30:00Z", {
        language: "en-US",
        time_format: "24",
      }),
    );
    expect(endTime(twentyFour)).toBe("14:30");
  });

  it("says the day too, when it ends on another one", async () => {
    vi.useFakeTimers({ now: NOW });
    const element = await show(endingAt("2026-11-29T13:30:00Z"));

    expect(endTime(element)).toBe("29 Nov, 14:30");
  });

  it("moves once the state of a change arrives, not before", async () => {
    vi.useFakeTimers({ now: NOW });
    const hass = endingAt("2026-11-28T13:30:00Z");
    const element = await show(hass);

    buttons(element)[2].click();
    await element.updateComplete;
    expect(endTime(element)).toBe("14:30");

    const stateObj = hass.states[ENTITY_ID];
    element.hass = {
      ...hass,
      states: {
        [ENTITY_ID]: {
          ...stateObj,
          attributes: {
            ...stateObj.attributes,
            finishes_at: "2026-11-28T13:35:00Z",
          },
        },
      },
    };
    await element.updateComplete;

    expect(endTime(element)).toBe("14:35");
  });

  it("is not there while the timer is paused or idle", async () => {
    for (const state of ["paused", "idle"]) {
      const element = await show(hassWith(tea(state)));

      expect(endsAt(element)).toBeNull();
    }
  });

  it("is not there when switched off", async () => {
    vi.useFakeTimers({ now: NOW });
    const element = await show(endingAt("2026-11-28T13:30:00Z"), {
      show_end_time: false,
    });

    expect(endsAt(element)).toBeNull();
    expect(buttons(element)).toHaveLength(3);
  });
});
