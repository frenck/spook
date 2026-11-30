import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import definition from "../src/elements/happiness-badge";
import { register } from "../src/registration";
import {
  HAPPINESS,
  HAPPY_HOME,
  happinessHass,
  withHome,
} from "./happiness-hass";
import { settle } from "./repairs-hass";

const TAG = "spook-happiness-badge";

type BadgeElement = HTMLElement & {
  hass?: HomeAssistant;
  preview: boolean;
  setConfig(config: Record<string, unknown>): void;
  updateComplete: Promise<boolean>;
};

const show = async (hass: HomeAssistant): Promise<BadgeElement> => {
  const element = document.createElement(TAG) as BadgeElement;
  element.setConfig({ type: `custom:${TAG}` });
  element.hass = hass;
  document.body.append(element);
  await settle(element);
  return element;
};

const badge = (element: BadgeElement) =>
  element.shadowRoot!.querySelector<HTMLElement>(".badge")!;

beforeAll(() => {
  register(definition);
});

afterEach(() => {
  document.body.replaceChildren();
});

describe("in the badge picker", () => {
  it("is listed with the tag the naming rule asks for, with a preview", () => {
    expect(window.customBadges).toContainEqual(
      expect.objectContaining({ type: TAG, preview: true }),
    );
  });

  it("has an empty form", () => {
    const form = (
      customElements.get(TAG) as unknown as {
        getConfigForm(): { schema: unknown[] };
      }
    ).getConfigForm();

    expect(form.schema).toEqual([]);
  });
});

describe("the badge", () => {
  it("shows the number, and the mood on hover", async () => {
    const element = await show(happinessHass(HAPPY_HOME));

    expect(element.hidden).toBe(false);
    expect(badge(element).querySelector(".content")!.textContent).toBe("88 %");
    expect(badge(element).title).toBe(
      "<component.spook.config_panel.happiness_card.name>, 88 %, [happy]",
    );
  });

  it("is the ghost on his own while Spook is still looking", async () => {
    const hass = happinessHass();
    const element = await show(hass);

    expect(badge(element).querySelector(".content")).toBeNull();
    expect(badge(element).title).toBe(
      "<component.spook.config_panel.happiness_card.looking>",
    );

    element.hass = withHome(hass, HAPPY_HOME);
    await settle(element);

    expect(badge(element).querySelector(".content")!.textContent).toBe("88 %");
  });

  it("wears the small face", async () => {
    const element = await show(happinessHass(HAPPY_HOME));
    await vi.waitFor(() =>
      expect(badge(element).querySelector("svg")).not.toBeNull(),
    );

    const svg = badge(element).querySelector("svg")!;
    expect(svg.getAttribute("data-size")).toBe("small");
    expect(svg.getAttribute("data-mood")).toBe("happy");
  });

  it("opens the more info of the happiness sensor, by mouse and by keyboard", async () => {
    const element = await show(happinessHass(HAPPY_HOME));
    const actions: unknown[] = [];
    element.addEventListener("hass-action", (event) =>
      actions.push((event as CustomEvent).detail),
    );

    badge(element).click();
    badge(element).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter" }),
    );

    const moreInfo = {
      action: "tap",
      config: { entity: HAPPINESS, tap_action: { action: "more-info" } },
    };
    expect(actions).toEqual([moreInfo, moreInfo]);
  });

  it("opens the happiness sensor while Spook is still looking", async () => {
    const element = await show(happinessHass());
    const actions: unknown[] = [];
    element.addEventListener("hass-action", (event) =>
      actions.push((event as CustomEvent).detail),
    );

    badge(element).click();

    expect(actions).toEqual([
      {
        action: "tap",
        config: { entity: HAPPINESS, tap_action: { action: "more-info" } },
      },
    ]);
  });

  it("follows another number format, in the same language", async () => {
    const hass = happinessHass(HAPPY_HOME);
    const element = await show(hass);

    element.hass = {
      ...hass,
      formatEntityState: vi.fn((stateObj) => `${stateObj.state},0 %`),
    };
    await settle(element);

    expect(badge(element).querySelector(".content")!.textContent).toBe(
      "88,0 %",
    );
  });

  it("still opens the happiness sensor when nothing counts", async () => {
    const element = await show(happinessHass({ looked: true }));
    const actions: unknown[] = [];
    element.addEventListener("hass-action", (event) =>
      actions.push((event as CustomEvent).detail),
    );

    badge(element).click();

    expect(actions).toEqual([
      {
        action: "tap",
        config: { entity: HAPPINESS, tap_action: { action: "more-info" } },
      },
    ]);
  });

  it("is gone without the sensors, and there in the editor", async () => {
    const hass = happinessHass();
    const element = await show({ ...hass, entities: {}, states: {} });
    expect(element.hidden).toBe(true);

    element.preview = true;
    await settle(element);

    expect(element.hidden).toBe(false);
  });
});
