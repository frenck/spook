import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HassEntity, HomeAssistant } from "@spook/shared/hass";
import { fakeHass } from "../../shared/tests/fake-hass";
import definition from "../src/elements/automation-actions-feature";
import { register } from "../src/registration";

const TAG = "spook-automation-actions-feature";
const ENTITY_ID = "automation.porch_lights";

// What a feature element is to the tile card that holds it.
type FeatureElement = HTMLElement & {
  hass?: HomeAssistant;
  context?: { entity_id?: string; area_id?: string };
  setConfig(config: Record<string, unknown>): void;
  updateComplete: Promise<boolean>;
};

const automation = (state: string): HassEntity => ({
  entity_id: ENTITY_ID,
  state,
  attributes: {},
  last_changed: "",
  last_updated: "",
});

const hassWith = (state: string, language = "en") =>
  fakeHass({
    language,
    states: { [ENTITY_ID]: automation(state) },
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

const labels = (element: FeatureElement) =>
  buttons(element).map((button) => button.getAttribute("aria-label"));

beforeAll(() => {
  register(definition);
});

afterEach(() => {
  document.body.replaceChildren();
});

describe("in the features editor", () => {
  it("is listed with the tag the naming rule asks for", () => {
    expect(window.customCardFeatures).toContainEqual(
      expect.objectContaining({ type: TAG, configurable: true }),
    );
  });

  it("is offered for an automation, and for nothing else", () => {
    const hass = fakeHass({
      states: {
        [ENTITY_ID]: automation("on"),
        "light.porch": { ...automation("on"), entity_id: "light.porch" },
      },
    });
    const isSupported = definition.isSupported!;

    expect(isSupported(hass, { entity_id: ENTITY_ID })).toBe(true);
    expect(isSupported(hass, { entity_id: "light.porch" })).toBe(false);
    // An automation that is gone has nothing to act on.
    expect(isSupported(hass, { entity_id: "automation.gone" })).toBe(false);
    // The area card hands its features an area, not an entity.
    expect(isSupported(hass, { area_id: "porch" })).toBe(false);
  });

  it("starts with the default durations, under the type a dashboard uses", () => {
    const element = customElements.get(TAG) as unknown as {
      getStubConfig(): Record<string, unknown>;
    };

    expect(element.getStubConfig()).toEqual({
      type: `custom:${TAG}`,
      durations: ["01:00:00", "04:00:00", "24:00:00"],
    });
  });

  it("has a form, labelled with Spook's own strings", () => {
    const element = customElements.get(TAG) as unknown as {
      getConfigForm(): {
        schema: { name: string }[];
        computeLabel(schema: { name: string }, localize: unknown): string;
        computeHelper(schema: { name: string }, localize: unknown): string;
      };
    };
    const form = element.getConfigForm();
    const localize = vi.fn((key: string) => `<${key}>`);

    expect(form.schema.map((field) => field.name)).toEqual([
      "durations",
      "trigger",
      "skip_condition",
    ]);
    expect(form.computeLabel({ name: "trigger" }, localize)).toBe(
      "<component.spook.config_panel.automation_actions_feature.editor.trigger.name>",
    );
    expect(form.computeHelper({ name: "trigger" }, localize)).toBe(
      "<component.spook.config_panel.automation_actions_feature.editor.trigger.description>",
    );
  });
});

describe("on a tile", () => {
  it("offers to run it, and to snooze it while it is on", async () => {
    const element = await show(hassWith("on"));

    expect(labels(element)).toEqual([
      "<component.spook.config_panel.automation_actions_feature.run>",
      "<component.spook.config_panel.automation_actions_feature.snooze>",
      "<component.spook.config_panel.automation_actions_feature.snooze>",
      "<component.spook.config_panel.automation_actions_feature.snooze>",
    ]);
  });

  it("offers to turn it on for a while, while it is off", async () => {
    const element = await show(hassWith("off"));

    expect(labels(element).slice(1)).toEqual([
      "<component.spook.config_panel.automation_actions_feature.turn_on_for>",
      "<component.spook.config_panel.automation_actions_feature.turn_on_for>",
      "<component.spook.config_panel.automation_actions_feature.turn_on_for>",
    ]);
  });

  it("says each duration in the language of the frontend", async () => {
    const hass = hassWith("on");
    const element = await show(hass, { durations: ["00:15:00", "24:00:00"] });

    expect(hass.localize).toHaveBeenCalledWith(
      "component.spook.config_panel.automation_actions_feature.snooze",
      { duration: "15 minutes" },
    );
    expect(hass.localize).toHaveBeenCalledWith(
      "component.spook.config_panel.automation_actions_feature.snooze",
      { duration: "1 day" },
    );
    const text = (selector: string) =>
      buttons(element).map(
        (button) => button.querySelector(selector)?.textContent ?? "",
      );
    expect(text(".text")).toEqual(["", "15 min", "1 day"]);
    // For a button too narrow for that.
    expect(text(".narrow")).toEqual(["", "15m", "1d"]);
  });

  it("can not be pressed while the automation is unavailable", async () => {
    const element = await show(hassWith("unavailable"));

    expect(buttons(element).every((button) => button.disabled)).toBe(true);
  });

  it("loads Spook's strings once per language", async () => {
    const hass = hassWith("on");
    const element = await show(hass);

    element.hass = { ...hass, states: { ...hass.states } };
    await element.updateComplete;
    expect(hass.loadBackendTranslation).toHaveBeenCalledExactlyOnceWith(
      "config_panel",
      "spook",
    );

    element.hass = { ...hass, language: "nl" };
    await element.updateComplete;
    expect(hass.loadBackendTranslation).toHaveBeenCalledTimes(2);
  });
});

describe("pressing a button", () => {
  it("runs the automation with Spook's run action", async () => {
    const hass = hassWith("on");
    const element = await show(hass);

    buttons(element)[0].click();

    expect(hass.callService).toHaveBeenCalledExactlyOnceWith(
      "automation",
      "run",
      {},
      { entity_id: ENTITY_ID },
    );
  });

  it("runs it by the trigger it was told, past the conditions if asked", async () => {
    const hass = hassWith("on");
    const element = await show(hass, {
      trigger: " arrived ",
      skip_condition: true,
    });

    buttons(element)[0].click();

    expect(hass.callService).toHaveBeenCalledExactlyOnceWith(
      "automation",
      "run",
      { trigger: "arrived", skip_condition: true },
      { entity_id: ENTITY_ID },
    );
  });

  it("snoozes it for the duration on the button", async () => {
    const hass = hassWith("on");
    const element = await show(hass, { durations: ["04:00:00", "00:30:00"] });

    // Shortest first, whatever order they were written in.
    buttons(element)[1].click();

    expect(hass.callService).toHaveBeenCalledExactlyOnceWith(
      "automation",
      "snooze",
      { duration: "00:30:00" },
      { entity_id: ENTITY_ID },
    );
  });

  it("turns it on for the duration on the button", async () => {
    const hass = hassWith("off");
    const element = await show(hass);

    buttons(element)[3].click();

    expect(hass.callService).toHaveBeenCalledExactlyOnceWith(
      "automation",
      "turn_on_for",
      { duration: "24:00:00" },
      { entity_id: ENTITY_ID },
    );
  });

  it("does not reach the tile under it, which has a tap action of its own", async () => {
    const element = await show(hassWith("on"));
    const tapped = vi.fn();
    document.body.addEventListener("click", tapped);

    buttons(element)[0].click();

    document.body.removeEventListener("click", tapped);
    expect(tapped).not.toHaveBeenCalled();
  });
});

/** A `hass` whose Spook holds this automation in a state until a time. */
const hassHolding = (state: string, held: "on" | "off" | undefined) => {
  const hass = hassWith(state);
  hass.locale = { language: "en-GB", time_format: "24", time_zone: "server" };
  hass.config = { time_zone: "Europe/Amsterdam" };
  hass.connection.subscribeMessage = vi.fn(async (callback) => {
    (callback as (event: unknown) => void)({
      held: held
        ? { [ENTITY_ID]: { state: held, until: "2099-06-01T12:30:00+00:00" } }
        : {},
    });
    return async () => {};
  }) as HomeAssistant["connection"]["subscribeMessage"];
  hass.localize = vi.fn((key: string, values?: Record<string, unknown>) =>
    values ? `<${key} ${JSON.stringify(values)}>` : `<${key}>`,
  );
  return hass;
};

const untilText = (element: FeatureElement) =>
  element.shadowRoot!.querySelector(".until")?.textContent?.trim();

describe("while Spook holds it", () => {
  it("says when a snoozed automation comes back, in place of the durations", async () => {
    const element = await show(hassHolding("off", "off"));
    await element.updateComplete;

    expect(untilText(element)).toBe(
      '<component.spook.config_panel.automation_actions_feature.back_at {"time":"1 Jun 2099, 14:30"}>',
    );
    expect(element.shadowRoot!.querySelector("time")!.dateTime).toBe(
      "2099-06-01T12:30:00+00:00",
    );
    // Turning a snoozed automation on for an hour would leave it off after.
    expect(labels(element)).toEqual([
      "<component.spook.config_panel.automation_actions_feature.run>",
    ]);
  });

  it("says until when one turned on for a while stays on", async () => {
    const element = await show(hassHolding("on", "on"));
    await element.updateComplete;

    expect(untilText(element)).toContain("automation_actions_feature.on_until");
    expect(labels(element)).toHaveLength(1);
  });

  it("offers the durations again once it is no longer in the state it is held in", async () => {
    // Like the moment between Spook writing a snooze down and moving it.
    const element = await show(hassHolding("on", "off"));
    await element.updateComplete;

    expect(untilText(element)).toBeUndefined();
    expect(labels(element).length).toBeGreaterThan(1);
  });

  it("offers the durations when nothing is held", async () => {
    const element = await show(hassHolding("on", undefined));
    await element.updateComplete;

    expect(untilText(element)).toBeUndefined();
    expect(labels(element).length).toBeGreaterThan(1);
  });

  it("shares one subscription between every tile on the page", async () => {
    const hass = hassHolding("off", "off");

    await show(hass);
    await show(hass);
    await show(hass);

    expect(hass.connection.subscribeMessage).toHaveBeenCalledOnce();
  });
});
