import { describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import { strategyTag, type StrategyDefinition } from "../src/registration";
import labelsDashboard from "../src/strategies/labels";
import {
  generateLabelsDashboard,
  labelledEntities,
  labelsToShow,
  shouldRegenerate,
  sortDomains,
  type Label,
  type LabelsDashboardConfig,
} from "../src/strategies/labels/dashboard";
import {
  configFromForm,
  createEditor,
  formData,
  formSchema,
} from "../src/strategies/labels/editor";

const LABELS: Label[] = [
  { label_id: "movie_night", name: "Movie night", icon: "mdi:movie" },
  { label_id: "bedtime", name: "bedtime" },
  { label_id: "unused", name: "Unused" },
];

/**
 * A home: a lamp and a TV labelled themselves, a heat pump labelled through
 * its device, a sensor in a labelled area, and the odd ones out.
 */
const makeHass = (labels: Label[] = LABELS) => {
  let labelChanged: (() => void) | undefined;

  const hass = {
    language: "en",
    states: {
      "light.lamp": {},
      "media_player.tv": {},
      "climate.heat_pump": {},
      "sensor.heat_pump_power": {},
      "sensor.bedroom_temperature": {},
    },
    entities: {
      "light.lamp": { entity_id: "light.lamp", labels: ["movie_night"] },
      "media_player.tv": {
        entity_id: "media_player.tv",
        labels: ["movie_night"],
      },
      "light.hidden": {
        entity_id: "light.hidden",
        labels: ["movie_night"],
        hidden: true,
      },
      "climate.heat_pump": {
        entity_id: "climate.heat_pump",
        device_id: "heat_pump",
      },
      "sensor.heat_pump_power": {
        entity_id: "sensor.heat_pump_power",
        device_id: "heat_pump",
        entity_category: "diagnostic",
      },
      "sensor.bedroom_temperature": {
        entity_id: "sensor.bedroom_temperature",
        device_id: "thermometer",
      },
      // On a device in the bedroom, but put in the hall itself.
      "light.hall": {
        entity_id: "light.hall",
        device_id: "thermometer",
        area_id: "hall",
      },
    },
    devices: {
      heat_pump: { id: "heat_pump", labels: ["movie_night"] },
      thermometer: { id: "thermometer", area_id: "bedroom" },
    },
    areas: {
      bedroom: { area_id: "bedroom", name: "Bedroom", labels: ["bedtime"] },
      hall: { area_id: "hall", name: "Hall" },
    },
    callWS: vi.fn(async () => labels),
    connection: {
      subscribeEvents: vi.fn(async (callback: () => void) => {
        labelChanged = callback;
        return async () => {};
      }),
    },
  } as unknown as HomeAssistant;

  return { hass, changeLabel: () => labelChanged?.() };
};

const localize = (key: string) => key.split(".").pop()!.toUpperCase();
const translationKey = (key: string) => `spook.${key}`;

const generate = (config: LabelsDashboardConfig, hass = makeHass().hass) =>
  generateLabelsDashboard(config, hass, localize, translationKey);

type Generated = Awaited<ReturnType<typeof generate>>;
type Section = Generated["views"][number]["sections"][number];

const strategyOf = (section: Section) =>
  "strategy" in section ? section.strategy : undefined;

const titles = (config: Generated) =>
  config.views[0].sections.map((section) => strategyOf(section)?.title);

describe("what a label reaches", () => {
  it("is what carries it, its devices, and what is in its areas", () => {
    const { hass } = makeHass();

    expect(
      labelledEntities(hass, "movie_night").map((entry) => entry.entity_id),
    ).toEqual([
      "light.lamp",
      "media_player.tv",
      "light.hidden",
      "climate.heat_pump",
      "sensor.heat_pump_power",
    ]);
  });

  it("goes by the entity's own area over its device's", () => {
    const { hass } = makeHass();

    expect(
      labelledEntities(hass, "bedtime").map((entry) => entry.entity_id),
    ).toEqual(["sensor.bedroom_temperature"]);
  });
});

describe("the labels that get a section", () => {
  it("are every label by name, without the hidden ones", () => {
    expect(
      labelsToShow(LABELS, { hidden_labels: ["unused"] }, "en").map(
        (label) => label.label_id,
      ),
    ).toEqual(["bedtime", "movie_night"]);
  });

  it("are the chosen ones in their order, skipping a removed one", () => {
    expect(
      labelsToShow(
        LABELS,
        {
          labels: ["unused", "gone", "movie_night"],
          hidden_labels: ["unused"],
        },
        "en",
      ).map((label) => label.label_id),
    ).toEqual(["unused", "movie_night"]);
  });
});

describe("the labels dashboard", () => {
  it("is one view with a section of core's per label, empty ones left out", async () => {
    const config = await generate({});
    const [view] = config.views;

    expect(view).toMatchObject({
      title: "TITLE",
      path: "labels",
      type: "sections",
      max_columns: 2,
    });
    expect(titles(config)).toEqual(["bedtime", "Movie night"]);
    expect(strategyOf(view.sections[1])).toEqual({
      type: "entities",
      title: "Movie night",
      target: { label_id: "movie_night" },
      entity_types: ["light", "climate", "media_player"],
      group_by: "area",
      include_config_and_diagnostic: false,
    });
  });

  it("passes the options on to every section", async () => {
    const config = await generate({
      labels: ["movie_night"],
      group_by: "type",
      include_config_and_diagnostic: true,
    });

    expect(strategyOf(config.views[0].sections[0])).toMatchObject({
      group_by: "type",
      include_config_and_diagnostic: true,
      entity_types: ["light", "climate", "media_player", "sensor"],
    });
  });

  it("gives one section alone two columns", async () => {
    const config = await generate({ labels: ["bedtime"] });

    expect(config.views[0].sections).toEqual([
      expect.objectContaining({ column_span: 2 }),
    ]);
  });

  it("keeps an empty label when asked, with every type so core says it is empty", async () => {
    const config = await generate({ labels: ["unused"], hide_empty: false });

    expect(strategyOf(config.views[0].sections[0])?.entity_types).toEqual([
      "light",
      "climate",
      "media_player",
      "sensor",
    ]);
  });

  it("says so when nothing carries a label", async () => {
    const config = await generate({ labels: ["unused"] });

    expect(config.views[0].sections).toEqual([
      {
        type: "grid",
        cards: [{ type: "markdown", content: "NOTHING_LABELLED" }],
        column_span: 2,
      },
    ]);
  });

  it("says so when there are no labels at all", async () => {
    const config = await generate({}, makeHass([]).hass);

    expect(config.views[0].sections).toEqual([
      expect.objectContaining({
        cards: [{ type: "markdown", content: "NO_LABELS" }],
      }),
    ]);
  });
});

describe("making it again", () => {
  it("follows the registries, and a label that changed", async () => {
    const { hass, changeLabel } = makeHass();
    await generate({}, hass);

    expect(shouldRegenerate(hass, { ...hass })).toBe(false);
    expect(shouldRegenerate(hass, { ...hass, entities: {} })).toBe(true);
    expect(shouldRegenerate(hass, { ...hass, devices: {} })).toBe(true);
    expect(shouldRegenerate(hass, { ...hass, areas: {} })).toBe(true);

    changeLabel();
    expect(shouldRegenerate(hass, { ...hass })).toBe(true);

    await generate({}, hass);
    expect(shouldRegenerate(hass, { ...hass })).toBe(false);
  });

  it("follows the labels once per connection", async () => {
    const { hass } = makeHass();
    await generate({}, hass);
    await generate({}, hass);

    expect(hass.connection.subscribeEvents).toHaveBeenCalledTimes(1);
    expect(hass.connection.subscribeEvents).toHaveBeenCalledWith(
      expect.any(Function),
      "label_registry_updated",
    );
  });
});

describe("sorting domains", () => {
  it("puts lights, climate and covers first, like the areas dashboard", () => {
    expect(
      sortDomains(["sensor", "cover", "light", "button", "light"]),
    ).toEqual(["light", "cover", "button", "sensor"]);
  });
});

describe("the editor", () => {
  it("leaves defaults out of the configuration", () => {
    const config = { type: "custom:spook-labels", other: 1 };

    expect(configFromForm(config, formData(config))).toEqual(config);
    expect(
      configFromForm(config, {
        ...formData(config),
        labels: ["bedtime"],
        hidden_labels: ["unused"],
        group_by: "none",
        hide_empty: false,
        include_config_and_diagnostic: true,
      }),
    ).toEqual({
      ...config,
      labels: ["bedtime"],
      group_by: "none",
      hide_empty: false,
      include_config_and_diagnostic: true,
    });
  });

  it("offers hidden labels only while every label shows", () => {
    const names = (labels: string[]) =>
      formSchema(LABELS, { ...formData({}), labels }, localize, "en").map(
        (field) => field.name,
      );

    expect(names([])).toContain("hidden_labels");
    expect(names(["bedtime"])).not.toContain("hidden_labels");
  });

  it("lists the labels by name, to drag in order", () => {
    const [labels] = formSchema(LABELS, formData({}), localize, "en");

    expect(labels.selector).toEqual({
      select: {
        multiple: true,
        reorder: true,
        options: [
          { value: "bedtime", label: "bedtime" },
          { value: "movie_night", label: "Movie night" },
          { value: "unused", label: "Unused" },
        ],
      },
    });
  });

  it("puts Home Assistant's form in, and says what changed", async () => {
    const { hass } = makeHass();
    Object.assign(hass, { loadBackendTranslation: vi.fn() });
    const editor = createEditor({
      loadTranslations: async () => localize,
      translationKey,
    }) as HTMLElement & {
      hass: HomeAssistant;
      setConfig: (config: LabelsDashboardConfig) => void;
    };
    editor.setConfig({ type: "custom:spook-labels", group_by: "floor" });
    editor.hass = hass;
    await vi.waitFor(() =>
      expect(editor.querySelector("ha-form")).not.toBeNull(),
    );

    const form = editor.querySelector("ha-form") as HTMLElement & {
      data: Record<string, unknown>;
      computeLabel: (schema: { name: string }) => string;
    };
    expect(form.data).toMatchObject({ group_by: "floor", hide_empty: true });
    expect(form.computeLabel({ name: "group_by" })).toBe("GROUP_BY");

    const changed = vi.fn();
    editor.addEventListener("config-changed", (event) =>
      changed((event as CustomEvent).detail.config),
    );
    form.dispatchEvent(
      new CustomEvent("value-changed", {
        detail: { value: { ...form.data, group_by: "area" } },
      }),
    );

    expect(changed).toHaveBeenCalledWith({ type: "custom:spook-labels" });
  });
});

describe("registering it", () => {
  it("is a dashboard Home Assistant finds as custom:spook-labels", () => {
    const definition = labelsDashboard as StrategyDefinition;

    expect(definition.kind).toBe("dashboard-strategy");
    expect(strategyTag(definition)).toBe("ll-strategy-dashboard-spook-labels");
  });

  it("makes nothing again before it was made", () => {
    const element = labelsDashboard.element as unknown as {
      shouldRegenerate: (
        config: unknown,
        oldHass: HomeAssistant,
        newHass: HomeAssistant,
      ) => boolean;
    };
    const { hass } = makeHass();

    expect(element.shouldRegenerate({}, hass, { ...hass, entities: {} })).toBe(
      false,
    );
  });
});
