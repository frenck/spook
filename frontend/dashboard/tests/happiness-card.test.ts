import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import definition from "../src/elements/happiness-card";
import { register } from "../src/registration";
import {
  HAPPINESS,
  HAPPY_HOME,
  MOOD,
  happinessHass,
  lensId,
  withHome,
} from "./happiness-hass";
import { settle } from "./repairs-hass";

const TAG = "spook-happiness-card";

type CardElement = HTMLElement & {
  hass?: HomeAssistant;
  preview: boolean;
  setConfig(config: Record<string, unknown>): void;
  updateComplete: Promise<boolean>;
};

const show = async (
  hass: HomeAssistant,
  config: Record<string, unknown> = {},
): Promise<CardElement> => {
  const element = document.createElement(TAG) as CardElement;
  element.setConfig({ type: `custom:${TAG}`, ...config });
  element.hass = hass;
  document.body.append(element);
  await settle(element);
  return element;
};

const text = (element: CardElement, selector: string) =>
  [...element.shadowRoot!.querySelectorAll(selector)].map((node) =>
    node.textContent?.trim(),
  );

const tapped = (element: CardElement) => {
  const actions: unknown[] = [];
  element.addEventListener("hass-action", (event) =>
    actions.push((event as CustomEvent).detail),
  );
  return actions;
};

const moreInfo = (entity: string) => ({
  action: "tap",
  config: { entity, tap_action: { action: "more-info" } },
});

beforeAll(() => {
  register(definition);
});

afterEach(() => {
  document.body.replaceChildren();
});

describe("in the card picker", () => {
  it("is listed with the tag the naming rule asks for, with a preview", () => {
    expect(window.customCards).toContainEqual(
      expect.objectContaining({ type: TAG, preview: true }),
    );
  });

  it("has a title in its form, and nothing else", () => {
    const form = (
      customElements.get(TAG) as unknown as {
        getConfigForm(): {
          schema: { name: string }[];
          computeLabel(schema: { name: string }, localize: unknown): string;
        };
      }
    ).getConfigForm();

    expect(form.schema.map((field) => field.name)).toEqual(["title"]);
    expect(form.computeLabel({ name: "title" }, (key: string) => key)).toBe(
      "component.spook.config_panel.happiness_card.editor.title.name",
    );
  });
});

describe("a home with a number", () => {
  it("shows the number, the mood in words, and the lenses with what to look at", async () => {
    const element = await show(happinessHass(HAPPY_HOME));

    expect(text(element, ".number")).toEqual(["88 %"]);
    expect(text(element, ".mood")).toEqual(["[happy]"]);
    expect(text(element, ".name")).toEqual([
      "<component.spook.entity.sensor.happiness_configuration.name>",
      "<component.spook.entity.sensor.happiness_reliable.name>",
      "<component.spook.entity.sensor.happiness_up_to_date.name>",
      "<component.spook.entity.sensor.happiness_recoverable.name>",
      "<component.spook.entity.sensor.happiness_secure.name>",
      "<component.spook.entity.sensor.happiness_system.name>",
    ]);
    expect(text(element, ".score")).toEqual([
      "80 %",
      "100 %",
      "100 %",
      "50 %",
      "100 %",
      "100 %",
    ]);
    expect(text(element, ".meta")).toEqual([
      '<component.spook.config_panel.happiness_card.to_look_at {"count":2}>',
      '<component.spook.config_panel.happiness_card.to_look_at {"count":1}>',
    ]);
  });

  it("never prints the keys of the checks that failed", async () => {
    const element = await show(happinessHass(HAPPY_HOME));

    expect(element.shadowRoot!.textContent).not.toContain("backup_automatic");
  });

  it("says a lens without a score of its own is not scored", async () => {
    const element = await show(
      happinessHass({
        ...HAPPY_HOME,
        lenses: { ...HAPPY_HOME.lenses, secure: "unknown" },
      }),
    );

    expect(text(element, ".score")[4]).toBe(
      "<component.spook.config_panel.happiness_card.no_score>",
    );
  });

  it("leaves a disabled lens out", async () => {
    const element = await show(
      happinessHass({ ...HAPPY_HOME, disabled: [lensId("secure")] }),
    );

    expect(text(element, ".score")).toHaveLength(5);
  });

  it("shows the title above it", async () => {
    const element = await show(happinessHass(HAPPY_HOME), { title: "Home" });

    const card = element.shadowRoot!.querySelector("ha-card") as HTMLElement & {
      header?: string;
    };
    expect(card.header).toBe("Home");
  });

  it("opens the more info of the happiness sensor, and of a lens", async () => {
    const element = await show(happinessHass(HAPPY_HOME));
    const actions = tapped(element);

    element.shadowRoot!.querySelector<HTMLElement>(".summary")!.click();
    element.shadowRoot!.querySelectorAll<HTMLElement>(".lens-row")[3].click();

    expect(actions).toEqual([
      moreInfo(HAPPINESS),
      moreInfo(lensId("recoverable")),
    ]);
  });

  it("opens the mood when the happiness sensor is disabled", async () => {
    const element = await show(
      happinessHass({ ...HAPPY_HOME, disabled: [HAPPINESS] }),
    );
    const actions = tapped(element);

    element.shadowRoot!.querySelector<HTMLElement>(".summary")!.click();

    expect(text(element, ".number")).toEqual([]);
    expect(actions).toEqual([moreInfo(MOOD)]);
  });

  it("opens nothing in a preview", async () => {
    const element = await show(happinessHass(HAPPY_HOME));
    element.preview = true;
    await settle(element);
    const actions = tapped(element);

    element.shadowRoot!.querySelector<HTMLElement>(".lens-row")!.click();

    expect(actions).toEqual([]);
  });
});

describe("right after a start", () => {
  it("says it is still looking, without a number or lenses", async () => {
    const element = await show(happinessHass());

    expect(text(element, ".words")).toEqual([
      "<component.spook.config_panel.happiness_card.looking>",
    ]);
    expect(text(element, ".number")).toEqual([]);
    expect(text(element, ".lens-row")).toEqual([]);
  });

  it("opens the happiness sensor when selected", async () => {
    const element = await show(happinessHass());
    const actions: unknown[] = [];
    element.addEventListener("hass-action", (event) =>
      actions.push((event as CustomEvent).detail),
    );

    element.shadowRoot!.querySelector<HTMLElement>("button.summary")!.click();

    expect(actions).toEqual([
      {
        action: "tap",
        config: { entity: HAPPINESS, tap_action: { action: "more-info" } },
      },
    ]);
  });

  it("shows the number once the home settled", async () => {
    const hass = happinessHass();
    const element = await show(hass);

    element.hass = withHome(hass, HAPPY_HOME);
    await settle(element);

    expect(text(element, ".number")).toEqual(["88 %"]);
  });

  it("does not draw again for a change elsewhere in the house", async () => {
    const hass = happinessHass(HAPPY_HOME);
    const element = await show(hass);
    const render = vi.spyOn(
      element as unknown as { render(): unknown },
      "render",
    );

    element.hass = {
      ...hass,
      states: { ...hass.states, "light.kitchen": hass.states[MOOD] },
    };
    await settle(element);

    expect(render).not.toHaveBeenCalled();
  });
});

describe("a home where nothing counts", () => {
  it("says it is not scored, and keeps the lenses", async () => {
    const element = await show(happinessHass({ looked: true }));

    expect(text(element, ".number")).toEqual([]);
    expect(text(element, ".mood")).toEqual([
      "<component.spook.config_panel.happiness_card.no_score>",
    ]);
    expect(text(element, ".lens-row")).toHaveLength(6);
  });

  it("opens the mood once the happiness sensor is disabled", async () => {
    const hass = happinessHass({ looked: true });
    const element = await show(hass);
    const actions: unknown[] = [];
    element.addEventListener("hass-action", (event) =>
      actions.push((event as CustomEvent).detail),
    );

    // Nothing on the card changes: no number, and no mood to show before.
    // Disabled: gone from the registry and the states, the rest the same.
    const without = <T>(items: Record<string, T>) =>
      Object.fromEntries(
        Object.entries(items).filter(([entityId]) => entityId !== HAPPINESS),
      );
    element.hass = {
      ...hass,
      states: without(hass.states),
      entities: without(hass.entities),
    };
    await settle(element);
    element.shadowRoot!.querySelector<HTMLElement>(".summary")!.click();

    expect(actions).toEqual([
      {
        action: "tap",
        config: { entity: MOOD, tap_action: { action: "more-info" } },
      },
    ]);
  });

  it("still opens the happiness sensor when the summary is selected", async () => {
    const element = await show(happinessHass({ looked: true }));
    const actions: unknown[] = [];
    element.addEventListener("hass-action", (event) =>
      actions.push((event as CustomEvent).detail),
    );

    element.shadowRoot!.querySelector<HTMLElement>(".summary")!.click();

    expect(actions).toEqual([
      {
        action: "tap",
        config: { entity: HAPPINESS, tap_action: { action: "more-info" } },
      },
    ]);
  });
});

describe("without the sensors", () => {
  it("says so when the last one is disabled while still looking", async () => {
    const allButOneLens = [
      HAPPINESS,
      MOOD,
      ...["reliable", "up_to_date", "recoverable", "secure", "system"].map(
        lensId,
      ),
    ];
    const hass = happinessHass({ disabled: allButOneLens });
    const element = await show(hass);
    expect(text(element, ".words")).toEqual([
      "<component.spook.config_panel.happiness_card.looking>",
    ]);

    // Disabled: gone from the registry and from the states.
    element.hass = { ...hass, entities: {}, states: {} };
    await settle(element);

    expect(text(element, ".words")).toEqual([
      "<component.spook.config_panel.happiness_card.missing>",
    ]);
  });

  it("has nothing to select", async () => {
    const hass = happinessHass();
    const element = await show({ ...hass, entities: {}, states: {} });

    expect(element.shadowRoot!.querySelector("button")).toBeNull();
  });

  it("says it cannot find them", async () => {
    const hass = happinessHass();
    const element = await show({ ...hass, entities: {}, states: {} });

    expect(text(element, ".words")).toEqual([
      "<component.spook.config_panel.happiness_card.missing>",
    ]);
  });
});

describe("the ghost", () => {
  it("is in his place, wearing the mood", async () => {
    const element = await show(happinessHass(HAPPY_HOME));
    await vi.waitFor(() =>
      expect(element.shadowRoot!.querySelector(".ghost svg")).not.toBeNull(),
    );

    expect(
      element
        .shadowRoot!.querySelector(".ghost svg")!
        .getAttribute("data-mood"),
    ).toBe("happy");
  });

  it("looks around while Spook is still looking", async () => {
    const element = await show(happinessHass());
    await vi.waitFor(() =>
      expect(element.shadowRoot!.querySelector(".ghost svg")).not.toBeNull(),
    );

    expect(
      element
        .shadowRoot!.querySelector(".ghost svg")!
        .getAttribute("data-mood"),
    ).toBe("looking");
  });
});
