import { describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import {
  register,
  strategyTag,
  type SpookElementDefinition,
  type StrategyDefinition,
} from "../src/registration";
import { dashboardConfig } from "../src/strategies/spook/layouts";

const elements = import.meta.glob<SpookElementDefinition>(
  "../src/elements/*.ts",
  { eager: true, import: "default" },
);
const strategies = import.meta.glob<StrategyDefinition>(
  "../src/strategies/*.ts",
  { eager: true, import: "default" },
);

/** The tags of Spook's elements, as a dashboard writes them. */
const spookTypes = new Set(
  Object.values(elements).map((definition) =>
    "tag" in definition ? `custom:${definition.tag}` : "",
  ),
);

/**
 * A `hass` the way a strategy gets it: without Spook's strings. Loading them
 * hands out a `localize` that has them, each one its own key in capitals.
 */
const makeHass = (loads = true): HomeAssistant =>
  ({
    language: "en",
    connection: {},
    localize: () => "",
    loadBackendTranslation: loads
      ? vi.fn(async () => (key: string) => key.split(".").pop()!.toUpperCase())
      : vi.fn(async () => {
          throw new Error("Offline");
        }),
  }) as unknown as HomeAssistant;

/** The static methods Home Assistant calls on the class of a strategy. */
interface StrategyClass {
  generate: (
    config: unknown,
    hass: HomeAssistant,
  ) => Promise<Record<string, unknown>>;
  shouldRegenerate?: () => boolean;
  getStubConfig?: () => { type: string };
  getCreateSuggestions?: () => { title?: string; icon?: string };
  noEditor?: boolean;
}

const strategyClass = (definition: StrategyDefinition) =>
  definition.element as unknown as StrategyClass;

const byType = (type: string): StrategyDefinition => {
  const found = Object.values(strategies).find(
    (definition) => definition.type === type,
  );
  if (!found) {
    throw new Error(`No strategy ${type}`);
  }
  return found;
};

type Dashboard = Awaited<ReturnType<typeof dashboardConfig>>;

const cardsIn = (config: Dashboard) =>
  config.views[0].sections.flatMap((section) => section.cards);

describe("the Spook dashboard", () => {
  it("is listed as a dashboard, with nothing to set", () => {
    const dashboard = byType("spook");

    expect(dashboard.kind).toBe("dashboard-strategy");
    expect(strategyTag(dashboard)).toBe("ll-strategy-dashboard-spook");
    expect(strategyClass(dashboard).noEditor).toBe(true);
    expect(strategyClass(dashboard).getCreateSuggestions?.()).toEqual({
      title: "Spook",
      icon: "mdi:ghost",
    });
  });

  it("is what the layout says, and never made again", async () => {
    const dashboard = strategyClass(byType("spook"));

    await expect(dashboard.generate({}, makeHass())).resolves.toEqual(
      await dashboardConfig(makeHass()),
    );
    expect(dashboard.shouldRegenerate?.()).toBe(false);
  });

  it("only uses Spook's own cards and badges, and core's two", async () => {
    const config = await dashboardConfig(makeHass());
    const types = [
      ...config.views[0].badges.map((badge) => badge.type),
      ...cardsIn(config).map((card) => card.type),
    ];

    for (const type of types) {
      if (type.startsWith("custom:")) {
        expect(spookTypes).toContain(type);
      } else {
        expect(["updates", "discovered-devices"]).toContain(type);
      }
    }
    expect(types).not.toContain("heading");
  });

  it("puts the happiness card on top, without a title", async () => {
    const [first] = (await dashboardConfig(makeHass())).views[0].sections;

    expect(first.cards[0]).toEqual({ type: "custom:spook-happiness-card" });
  });

  it("titles the other cards in the language of the frontend", async () => {
    const titles = cardsIn(await dashboardConfig(makeHass()))
      .filter((card) => card.type.startsWith("custom:"))
      .map((card) => card.title);

    expect(titles).toEqual([
      undefined,
      "REPAIRS",
      "FAILED_INTEGRATIONS",
      "UNAVAILABLE_DEVICES",
      "BATTERIES",
      "HELD_AUTOMATIONS",
    ]);
  });

  it("lists five repairs, not every one, with or without Spook's strings", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    for (const hass of [makeHass(), makeHass(false)]) {
      const repairs = cardsIn(await dashboardConfig(hass)).find(
        (card) => card.type === "custom:spook-repairs-card",
      );
      expect(repairs?.max_issues).toBe(5);
    }
  });

  it("still shows without Spook's strings, untitled", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    const cards = cardsIn(await dashboardConfig(makeHass(false)));

    expect(cards.some((card) => "title" in card)).toBe(false);
    expect(cards).toHaveLength(8);
  });

  it("hides core's cards when they have nothing to say", async () => {
    const core = cardsIn(await dashboardConfig(makeHass())).filter(
      (card) => !card.type.startsWith("custom:"),
    );

    expect(core).toHaveLength(2);
    for (const card of core) {
      expect(card.hide_empty).toBe(true);
    }
  });
});

describe("the sections", () => {
  const sections = Object.values(strategies).filter(
    (definition) => definition.kind === "section-strategy",
  );

  it("hold the same cards as the Spook dashboard", async () => {
    const dashboard = cardsIn(await dashboardConfig(makeHass())).filter(
      (card) => card.type.startsWith("custom:"),
    );
    const own = await Promise.all(
      sections.map(async (definition) => {
        const generated = await strategyClass(definition).generate(
          {},
          makeHass(),
        );
        return (generated.cards as { type: string }[])[0];
      }),
    );

    const byType = (a: { type: string }, b: { type: string }) =>
      a.type.localeCompare(b.type);
    expect(own.sort(byType)).toEqual(dashboard.sort(byType));
  });

  it.each(sections.map((definition) => [definition.type, definition]))(
    "%s holds its card alone, and has a preview",
    async (type, definition) => {
      const section = strategyClass(definition);
      const generated = await section.generate({}, makeHass());

      expect(strategyTag(definition)).toBe(`ll-strategy-section-${type}`);
      expect(generated.type).toBe("grid");
      expect(generated.cards).toEqual([
        expect.objectContaining({ type: `custom:${type}-card` }),
      ]);
      expect(spookTypes).toContain(`custom:${type}-card`);
      expect(section.getStubConfig?.()).toEqual({ type: `custom:${type}` });
      expect(section.shouldRegenerate?.()).toBe(false);
    },
  );
});

describe("registering them", () => {
  it("lists the dashboards and the sections", () => {
    for (const definition of Object.values(strategies)) {
      register(definition);
    }

    expect(
      window.customStrategies
        ?.filter((entry) => entry.strategyType === "dashboard")
        .sort((one, other) => one.type.localeCompare(other.type)),
    ).toEqual([
      expect.objectContaining({ type: "spook", name: "Spook" }),
      expect.objectContaining({
        type: "spook-camera-wall",
        name: "Camera wall",
      }),
    ]);
    expect(
      window.customStrategies
        ?.filter((entry) => entry.strategyType === "section")
        .map((entry) => entry.type)
        .sort(),
    ).toEqual([
      "spook-batteries",
      "spook-failed-integrations",
      "spook-happiness",
      "spook-held-automations",
      "spook-repairs",
      "spook-unavailable-devices",
    ]);
  });
});
