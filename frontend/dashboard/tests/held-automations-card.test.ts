import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import definition from "../src/elements/held-automations-card";
import { register } from "../src/registration";
import { automation, heldHass } from "./held-hass";
import { settle } from "./repairs-hass";

const TAG = "spook-held-automations-card";

type CardElement = HTMLElement & {
  hass?: HomeAssistant;
  preview: boolean;
  connectedWhileHidden: boolean;
  setConfig(config: Record<string, unknown>): void;
  getGridOptions(): Record<string, unknown>;
  updateComplete: Promise<boolean>;
};

const elementClass = () =>
  customElements.get(TAG) as unknown as {
    getStubConfig(): Record<string, unknown>;
    getConfigForm(): {
      schema: { name: string }[];
      computeLabel(schema: { name: string }, localize: unknown): string;
    };
  };

// 14:30 and 15:00 in Amsterdam, where the fake Home Assistant is, today.
const SOON = "2026-11-29T13:30:00+00:00";
const LATER = "2026-11-29T14:00:00+00:00";

/** Puts the card on a page, the way a section does. */
const show = async (
  hass: HomeAssistant,
  config: Record<string, unknown> = {},
  { preview = false } = {},
): Promise<CardElement> => {
  const element = document.createElement(TAG) as CardElement;
  element.setConfig({ type: `custom:${TAG}`, ...config });
  element.preview = preview;
  element.hass = hass;
  document.body.append(element);
  await settle(element);
  return element;
};

const names = (element: CardElement) =>
  [...element.shadowRoot!.querySelectorAll(".name")].map((name) =>
    name.textContent?.trim(),
  );

const untils = (element: CardElement) =>
  [...element.shadowRoot!.querySelectorAll(".until")].map((until) =>
    until.textContent?.trim(),
  );

const endButtons = (element: CardElement) => [
  ...element.shadowRoot!.querySelectorAll<HTMLButtonElement>("button.end"),
];

beforeAll(() => {
  register(definition);
});

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe("in the card picker", () => {
  it("is listed with the tag the naming rule asks for, with a preview", () => {
    expect(window.customCards).toContainEqual(
      expect.objectContaining({ type: TAG, preview: true }),
    );
  });

  it("starts with nothing to set", () => {
    expect(elementClass().getStubConfig()).toEqual({});
  });

  it("has a form for its options, named like the repairs card's", () => {
    const form = elementClass().getConfigForm();

    expect(form.schema.map((field) => field.name)).toEqual([
      "title",
      "show_empty",
    ]);
    expect(
      form.computeLabel({ name: "show_empty" }, (key: string) => key),
    ).toBe(
      "component.spook.config_panel.held_automations_card.editor.show_empty.name",
    );
  });

  it("takes the whole width of a section, as high as the list is", async () => {
    const { hass } = heldHass();
    const element = await show(hass);

    expect(element.getGridOptions()).toEqual({
      columns: 12,
      rows: "auto",
      min_columns: 6,
    });
  });
});

describe("with automations on hold", () => {
  it("lists them, soonest back first, in the words of the feature", async () => {
    vi.useFakeTimers({
      now: new Date("2026-11-29T09:00:00+00:00"),
      toFake: ["Date"],
    });
    const { hass, hold } = heldHass([
      automation("automation.porch", "on", "Porch lights"),
      automation("automation.alarm", "off", "Alarm"),
    ]);
    const element = await show(hass);

    hold({
      "automation.porch": { state: "on", until: LATER },
      "automation.alarm": { state: "off", until: SOON },
    });
    await settle(element);

    expect(names(element)).toEqual(["Alarm", "Porch lights"]);
    expect(untils(element)).toEqual([
      '<component.spook.config_panel.automation_actions_feature.back_at {"time":"14:30"}>',
      '<component.spook.config_panel.automation_actions_feature.on_until {"time":"15:00"}>',
    ]);
    expect(element.hidden).toBe(false);
  });

  it("writes the day of a hold that ends on another day", async () => {
    vi.useFakeTimers({
      now: new Date("2026-11-29T09:00:00+00:00"),
      toFake: ["Date"],
    });
    const { hass, hold } = heldHass([automation("automation.alarm", "off")]);
    const element = await show(hass);

    hold({
      "automation.alarm": { state: "off", until: "2026-11-30T06:00:00+00:00" },
    });
    await settle(element);

    expect(untils(element)[0]).toContain('"time":"Nov 30, 07:00"');
    // Without a name, the entity ID, rather than nothing.
    expect(names(element)).toEqual(["automation.alarm"]);
  });

  it("leaves out one that is not (yet) in the state it is held in", async () => {
    // Spook writes a snooze down a moment before it turns the automation
    // off, and one that was away when its time came stays written down.
    const { hass, hold } = heldHass([
      automation("automation.alarm", "on"),
      automation("automation.porch", "unavailable"),
    ]);
    const element = await show(hass);

    hold({
      "automation.alarm": { state: "off", until: SOON },
      "automation.porch": { state: "on", until: SOON },
    });
    await settle(element);

    expect(names(element)).toEqual([]);
    expect(element.hidden).toBe(true);
  });

  it("wakes a snoozed one by turning it on, which ends the snooze", async () => {
    const { hass, hold } = heldHass([automation("automation.alarm", "off")]);
    const element = await show(hass);
    hold({ "automation.alarm": { state: "off", until: SOON } });
    await settle(element);

    const [wake] = endButtons(element);
    expect(wake.textContent).toContain(
      "<component.spook.config_panel.held_automations_card.wake>",
    );
    wake.click();

    expect(hass.callService).toHaveBeenCalledExactlyOnceWith(
      "automation",
      "turn_on",
      {},
      { entity_id: "automation.alarm" },
    );
  });

  it("turns one off that was on for a while, letting a run finish", async () => {
    const { hass, hold } = heldHass([automation("automation.porch", "on")]);
    const element = await show(hass);
    hold({ "automation.porch": { state: "on", until: SOON } });
    await settle(element);

    endButtons(element)[0].click();

    // What Spook itself does when the time is up: ending early is the
    // same thing, sooner.
    expect(hass.callService).toHaveBeenCalledExactlyOnceWith(
      "automation",
      "turn_off",
      { stop_actions: false },
      { entity_id: "automation.porch" },
    );
  });

  it("does not end a hold twice while the first press is on its way", async () => {
    const { hass, hold } = heldHass([automation("automation.alarm", "off")]);
    let done: () => void = () => {};
    hass.callService = vi.fn(
      () =>
        new Promise<undefined>((resolve) => (done = () => resolve(undefined))),
    );
    const element = await show(hass);
    hold({ "automation.alarm": { state: "off", until: SOON } });
    await settle(element);

    endButtons(element)[0].click();
    await settle(element);
    expect(endButtons(element)[0].disabled).toBe(true);

    done();
    await settle(element);
    expect(endButtons(element)[0].disabled).toBe(false);
  });

  it("drops a woken one as soon as it is on, and goes when it was the last", async () => {
    const { hass, hold } = heldHass([automation("automation.alarm", "off")]);
    const element = await show(hass);
    hold({ "automation.alarm": { state: "off", until: SOON } });
    await settle(element);

    element.hass = {
      ...hass,
      states: { "automation.alarm": automation("automation.alarm", "on") },
    };
    await settle(element);

    expect(names(element)).toEqual([]);
    expect(element.hidden).toBe(true);
  });

  it("goes once Spook puts the last one back by itself", async () => {
    const { hass, hold } = heldHass([automation("automation.alarm", "off")]);
    const element = await show(hass);
    hold({ "automation.alarm": { state: "off", until: SOON } });
    await settle(element);
    expect(element.hidden).toBe(false);

    hold({});
    await settle(element);

    expect(element.hidden).toBe(true);
  });

  it("opens the automation's more info dialog when it is selected", async () => {
    const { hass, hold } = heldHass([automation("automation.alarm", "off")]);
    const element = await show(hass);
    hold({ "automation.alarm": { state: "off", until: SOON } });
    await settle(element);
    const actions: CustomEvent[] = [];
    window.addEventListener("hass-action", (event) =>
      actions.push(event as CustomEvent),
    );

    element
      .shadowRoot!.querySelector<HTMLButtonElement>("button.automation")!
      .click();

    expect(actions[actions.length - 1]!.detail).toEqual({
      config: {
        entity: "automation.alarm",
        tap_action: { action: "more-info" },
      },
      action: "tap",
    });
  });

  it("gives a user without admin rights the button too", async () => {
    // Spook only sends them what they may read, and Home Assistant says
    // nothing about who may control what.
    const { hass, hold } = heldHass([automation("automation.alarm", "off")]);
    hass.user = { id: "def", name: "Guest", is_admin: false };
    const element = await show(hass);
    hold({ "automation.alarm": { state: "off", until: SOON } });
    await settle(element);

    expect(endButtons(element)).toHaveLength(1);
  });
});

describe("with nothing on hold", () => {
  it("is not there, before Spook answered either", async () => {
    const { hass, hold } = heldHass();
    const element = await show(hass);
    expect(element.hidden).toBe(true);
    expect(element.connectedWhileHidden).toBe(true);

    hold({});
    await settle(element);

    expect(element.hidden).toBe(true);
  });

  it("stays and says so, with the ghost, when asked", async () => {
    const { hass, hold } = heldHass();
    const element = await show(hass, { show_empty: true });
    hold({});
    await settle(element);
    await vi.waitFor(() =>
      expect(element.shadowRoot!.querySelector(".ghost")).not.toBeNull(),
    );

    expect(element.hidden).toBe(false);
    expect(element.shadowRoot!.querySelector(".empty")!.textContent).toContain(
      "<component.spook.config_panel.held_automations_card.empty>",
    );
  });

  it("says nothing while Spook is away, rather than all is quiet", async () => {
    const { hass, hold, unload } = heldHass([
      automation("automation.alarm", "off"),
    ]);
    const element = await show(hass, { show_empty: true });
    hold({ "automation.alarm": { state: "off", until: SOON } });
    await settle(element);

    unload();
    await settle(element);

    // Nobody puts the automation back while Spook is gone, and "nothing on
    // hold" would not be true either. Not a blank card: none at all.
    expect(names(element)).toEqual([]);
    expect(element.shadowRoot!.querySelector(".empty")).toBeNull();
    expect(element.hidden).toBe(true);
  });

  it("waits for Spook before it stays, rather than stand there blank", async () => {
    const { hass, hold } = heldHass();
    const element = await show(hass, { show_empty: true });
    expect(element.hidden).toBe(true);

    hold({});
    await settle(element);

    expect(element.hidden).toBe(false);
  });

  it("shows what it looks like empty in the editor, even before Spook said", async () => {
    const { hass } = heldHass();
    const element = await show(hass, {}, { preview: true });

    expect(element.hidden).toBe(false);
    expect(element.shadowRoot!.querySelector(".empty")).not.toBeNull();
  });

  it("says so when the holds could not be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { hass } = heldHass([], {
      refuse: { code: "unauthorized", message: "No" },
    });
    const element = await show(hass);

    expect(element.hidden).toBe(false);
    expect(
      element.shadowRoot!.querySelector(".problem")!.textContent,
    ).toContain("<component.spook.config_panel.held_automations_card.failed>");
    vi.restoreAllMocks();
  });
});

describe("as a preview", () => {
  it("does nothing when pressed", async () => {
    const { hass, hold } = heldHass([automation("automation.alarm", "off")]);
    const element = await show(hass, {}, { preview: true });
    hold({ "automation.alarm": { state: "off", until: SOON } });
    await settle(element);
    const actions: Event[] = [];
    window.addEventListener("hass-action", (event) => actions.push(event));

    expect(
      element.shadowRoot!.querySelector("ha-card")!.hasAttribute("inert"),
    ).toBe(true);

    endButtons(element)[0].click();
    element
      .shadowRoot!.querySelector<HTMLButtonElement>("button.automation")!
      .click();

    expect(hass.callService).not.toHaveBeenCalled();
    expect(actions).toHaveLength(0);
  });
});
