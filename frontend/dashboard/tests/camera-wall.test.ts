import { describe, expect, it, vi } from "vitest";
import type { HassEntity, HomeAssistant } from "@spook/shared/hass";
import { fakeHass } from "../../shared/tests/fake-hass";
import { strategyTag } from "../src/registration";
import cameraWall from "../src/strategies/camera-wall";
import type { CameraWallConfig } from "../src/strategies/camera-wall/config";
import {
  CAMERA_WALL_EDITOR_TAG,
  editedConfig,
} from "../src/strategies/camera-wall/editor";
import {
  cameraWallLayout,
  findCameras,
  groupCameras,
} from "../src/strategies/camera-wall/layout";

const TYPE = "custom:spook-camera-wall";

const state = (
  entityId: string,
  attributes: Record<string, unknown> = {},
  value = "idle",
): HassEntity => ({
  entity_id: entityId,
  state: value,
  attributes,
  last_changed: "",
  last_updated: "",
});

/**
 * A home with three cameras: the front door downstairs with motion and a
 * person sensor on its device, the garden outside without a floor, and the
 * attic one somebody hid. Plus one camera from YAML, without a registry
 * entry or a place.
 */
const makeHass = (overrides: Partial<HomeAssistant> = {}): HomeAssistant =>
  fakeHass({
    states: {
      "camera.front_door": state("camera.front_door", {
        friendly_name: "Front door",
      }),
      "camera.garden": state("camera.garden", { friendly_name: "Garden" }),
      "camera.attic": state("camera.attic", { friendly_name: "Attic" }),
      "camera.yaml": state("camera.yaml", { friendly_name: "Driveway" }),
      "binary_sensor.front_door_motion": state(
        "binary_sensor.front_door_motion",
        { device_class: "motion" },
        "off",
      ),
      "binary_sensor.front_door_person": state(
        "binary_sensor.front_door_person",
        { device_class: "occupancy" },
        "off",
      ),
      "binary_sensor.front_door_tamper": state(
        "binary_sensor.front_door_tamper",
        { device_class: "tamper" },
        "off",
      ),
      "binary_sensor.front_door_hidden": state(
        "binary_sensor.front_door_hidden",
        { device_class: "motion" },
        "off",
      ),
      "binary_sensor.hallway_motion": state(
        "binary_sensor.hallway_motion",
        { device_class: "motion" },
        "off",
      ),
    },
    entities: {
      "camera.front_door": {
        entity_id: "camera.front_door",
        device_id: "doorbell",
      },
      "camera.garden": {
        entity_id: "camera.garden",
        device_id: "garden",
        area_id: "garden",
      },
      "camera.attic": {
        entity_id: "camera.attic",
        device_id: "attic",
        hidden: true,
      },
      "binary_sensor.front_door_motion": {
        entity_id: "binary_sensor.front_door_motion",
        device_id: "doorbell",
      },
      "binary_sensor.front_door_person": {
        entity_id: "binary_sensor.front_door_person",
        device_id: "doorbell",
      },
      "binary_sensor.front_door_tamper": {
        entity_id: "binary_sensor.front_door_tamper",
        device_id: "doorbell",
      },
      "binary_sensor.front_door_hidden": {
        entity_id: "binary_sensor.front_door_hidden",
        device_id: "doorbell",
        hidden: true,
      },
      "binary_sensor.hallway_motion": {
        entity_id: "binary_sensor.hallway_motion",
        device_id: "hallway",
      },
    },
    devices: {
      doorbell: { id: "doorbell", area_id: "hallway" },
      garden: { id: "garden", area_id: "porch" },
      attic: { id: "attic", area_id: "attic" },
      hallway: { id: "hallway", area_id: "hallway" },
    },
    // Sorted by somebody: the garden first.
    areas: {
      garden: { area_id: "garden", name: "Garden", icon: "mdi:flower" },
      hallway: { area_id: "hallway", name: "Hallway", floor_id: "ground" },
      porch: { area_id: "porch", name: "Porch", floor_id: "ground" },
    },
    floors: { ground: { floor_id: "ground", name: "Ground floor" } },
    ...overrides,
  });

const config = (options: Partial<CameraWallConfig> = {}): CameraWallConfig => ({
  type: TYPE,
  ...options,
});

/** Spook's strings, each its own key in capitals. */
const localize = (key: string) => key.toUpperCase();

type Layout = ReturnType<typeof cameraWallLayout>;
type Card = Record<string, unknown>;

const sectionsOf = (layout: Layout) => layout.views[0].sections;
const cardsOf = (layout: Layout) =>
  sectionsOf(layout).flatMap((section) => section.cards as Card[]);
const cameraCards = (layout: Layout) =>
  cardsOf(layout).filter((card) => card.type === "picture-glance");

describe("finding the cameras", () => {
  it("takes every camera that is not hidden, by name", () => {
    expect(
      findCameras(makeHass(), config()).map((camera) => camera.entityId),
    ).toEqual(["camera.yaml", "camera.front_door", "camera.garden"]);
  });

  it("takes the chosen ones in their order, hidden too, gone ones not", () => {
    expect(
      findCameras(
        makeHass(),
        config({ cameras: ["camera.garden", "camera.gone", "camera.attic"] }),
      ).map((camera) => camera.entityId),
    ).toEqual(["camera.garden", "camera.attic"]);
  });

  it("finds the detection sensors on the camera's own device", () => {
    const [frontDoor] = findCameras(
      makeHass(),
      config({ cameras: ["camera.front_door"] }),
    );

    // Not the hidden one, not the tamper sensor, not the hallway's motion
    // sensor in the same area.
    expect(frontDoor.sensors).toEqual([
      "binary_sensor.front_door_motion",
      "binary_sensor.front_door_person",
    ]);
  });

  it("orders the sensors by the device classes asked for", () => {
    const [frontDoor] = findCameras(
      makeHass(),
      config({
        cameras: ["camera.front_door"],
        detection_classes: ["occupancy", "tamper"],
      }),
    );

    expect(frontDoor.sensors).toEqual([
      "binary_sensor.front_door_person",
      "binary_sensor.front_door_tamper",
    ]);
  });

  it("puts a camera on a device that is part of another where that one is", () => {
    const hass = makeHass();
    hass.devices.doorbell = {
      id: "doorbell",
      area_id: null,
      parent_device_id: "hub",
    };
    hass.devices.hub = { id: "hub", area_id: "porch" };

    const [frontDoor] = findCameras(
      hass,
      config({ cameras: ["camera.front_door"] }),
    );

    expect(frontDoor).toMatchObject({ areaId: "porch", floorId: "ground" });
  });

  it("puts a camera in its own area before its device's", () => {
    const cameras = findCameras(makeHass(), config());
    const place = (entityId: string) =>
      cameras.find((camera) => camera.entityId === entityId);

    expect(place("camera.garden")).toMatchObject({ areaId: "garden" });
    expect(place("camera.garden")?.floorId).toBeUndefined();
    expect(place("camera.front_door")).toMatchObject({
      areaId: "hallway",
      floorId: "ground",
    });
    expect(place("camera.yaml")?.areaId).toBeUndefined();
  });
});

describe("grouping the cameras", () => {
  const groups = (options: Partial<CameraWallConfig>) => {
    const hass = makeHass();
    return groupCameras(
      hass,
      config(options),
      findCameras(hass, config(options)),
    ).map((group) => ({
      id: group.id,
      cameras: group.cameras.map((camera) => camera.entityId),
    }));
  };

  it("by area, in the order of the areas, the rest last", () => {
    expect(groups({})).toEqual([
      { id: "garden", cameras: ["camera.garden"] },
      { id: "hallway", cameras: ["camera.front_door"] },
      { id: "", cameras: ["camera.yaml"] },
    ]);
  });

  it("by floor", () => {
    expect(groups({ group_by: "floor" })).toEqual([
      { id: "ground", cameras: ["camera.front_door"] },
      { id: "", cameras: ["camera.yaml", "camera.garden"] },
    ]);
  });

  it("not at all", () => {
    expect(groups({ group_by: "none" })).toEqual([
      {
        id: "",
        cameras: ["camera.yaml", "camera.front_door", "camera.garden"],
      },
    ]);
  });

  it("where the chosen cameras put them", () => {
    expect(
      groups({
        cameras: ["camera.yaml", "camera.front_door", "camera.garden"],
      }),
    ).toEqual([
      { id: "", cameras: ["camera.yaml"] },
      { id: "hallway", cameras: ["camera.front_door"] },
      { id: "garden", cameras: ["camera.garden"] },
    ]);
  });
});

describe("the wall", () => {
  it("is one sections view with the columns asked for", () => {
    const [view] = cameraWallLayout(config(), makeHass(), localize).views;

    expect(view).toMatchObject({
      title: "TITLE",
      type: "sections",
      max_columns: 4,
      dense_section_placement: true,
    });
    expect(
      cameraWallLayout(config({ max_columns: 2 }), makeHass(), localize)
        .views[0].max_columns,
    ).toBe(2);
  });

  it("shows each camera as a still picture glance with its sensors", () => {
    const cards = cameraCards(
      cameraWallLayout(
        config({ promote_activity: false }),
        makeHass(),
        localize,
      ),
    );

    expect(cards.find((card) => card.entity === "camera.front_door")).toEqual({
      type: "picture-glance",
      title: "Front door",
      camera_image: "camera.front_door",
      camera_view: "auto",
      entity: "camera.front_door",
      entities: [
        { entity: "binary_sensor.front_door_motion" },
        { entity: "binary_sensor.front_door_person" },
      ],
      aspect_ratio: "16:9",
      fit_mode: "cover",
      grid_options: { columns: 12 },
    });
  });

  it("plays every camera live when asked", () => {
    const cards = cameraCards(
      cameraWallLayout(config({ camera_view: "live" }), makeHass(), localize),
    );

    expect(cards.every((card) => card.camera_view === "live")).toBe(true);
  });

  it("heads each group with the name and icon of its place", () => {
    const headings = cardsOf(
      cameraWallLayout(
        config({ promote_activity: false, show_events: false }),
        makeHass(),
        localize,
      ),
    ).filter((card) => card.type === "heading");

    expect(headings).toEqual([
      { type: "heading", heading: "Garden", icon: "mdi:flower" },
      { type: "heading", heading: "Hallway" },
      { type: "heading", heading: "NO_PLACE" },
    ]);
  });

  it("goes without headings when not grouped", () => {
    const sections = sectionsOf(
      cameraWallLayout(
        config({
          group_by: "none",
          promote_activity: false,
          show_events: false,
        }),
        makeHass(),
        localize,
      ),
    );

    expect(sections).toHaveLength(1);
    expect(sections[0].column_span).toBe(3);
    expect(sections[0].cards.map((card) => card.type)).toEqual([
      "picture-glance",
      "picture-glance",
      "picture-glance",
    ]);
  });

  it("makes a section as wide as its cameras, up to the columns", () => {
    const sections = sectionsOf(
      cameraWallLayout(
        config({
          group_by: "none",
          max_columns: 2,
          promote_activity: false,
          show_events: false,
        }),
        makeHass(),
        localize,
      ),
    );

    expect(sections[0].column_span).toBe(2);
  });

  it("puts the cameras with activity on top, big and live, while it lasts", () => {
    const [activity] = sectionsOf(
      cameraWallLayout(config(), makeHass(), localize),
    );
    const sensors = [
      "binary_sensor.front_door_motion",
      "binary_sensor.front_door_person",
    ];
    const whileOn = {
      condition: "or",
      conditions: sensors.map((entity) => ({
        condition: "state",
        entity,
        state: "on",
      })),
    };

    expect(activity.background).toEqual({ color: "red" });
    expect(activity.visibility).toEqual([whileOn]);
    expect(activity.cards[0]).toMatchObject({
      type: "heading",
      heading: "ACTIVITY",
    });
    // Only the front door has sensors.
    expect(activity.cards.slice(1)).toEqual([
      expect.objectContaining({
        entity: "camera.front_door",
        camera_view: "live",
        grid_options: { columns: "full" },
        visibility: [whileOn],
      }),
    ]);
  });

  it("lists the events of the sensors last", () => {
    const sections = sectionsOf(
      cameraWallLayout(config(), makeHass(), localize),
    );

    expect(sections[sections.length - 1].cards[1]).toMatchObject({
      type: "logbook",
      hours_to_show: 24,
      target: {
        entity_id: [
          "binary_sensor.front_door_motion",
          "binary_sensor.front_door_person",
        ],
      },
    });
  });

  it("has no activity or events without detection sensors", () => {
    const types = cardsOf(
      cameraWallLayout(
        config({ detection_classes: ["sound"] }),
        makeHass(),
        localize,
      ),
    ).map((card) => card.type);

    expect(types).not.toContain("logbook");
    expect(
      sectionsOf(
        cameraWallLayout(
          config({ detection_classes: ["sound"] }),
          makeHass(),
          localize,
        ),
      ).some((section) => section.background),
    ).toBe(false);
  });

  it("keeps an unavailable camera out of the activity on top too", () => {
    const [activity] = sectionsOf(
      cameraWallLayout(
        config({ hide_unavailable: true }),
        makeHass(),
        localize,
      ),
    );
    const [, frontDoor] = activity.cards as Card[];

    expect(frontDoor.visibility).toEqual([
      {
        condition: "state",
        entity: "camera.front_door",
        state_not: "unavailable",
      },
      expect.objectContaining({ condition: "or" }),
    ]);
    expect(activity.visibility).toEqual([
      {
        condition: "or",
        conditions: (activity.cards as Card[])
          .slice(1)
          .map((card) => ({ condition: "and", conditions: card.visibility })),
      },
    ]);
  });

  it("hides unavailable cameras only when asked", () => {
    const visibility = (hide: boolean) =>
      cameraCards(
        cameraWallLayout(
          config({ hide_unavailable: hide, promote_activity: false }),
          makeHass(),
          localize,
        ),
      ).map((card) => card.visibility);

    expect(visibility(false).every((rule) => rule === undefined)).toBe(true);
    expect(visibility(true)[0]).toEqual([
      { condition: "state", entity: "camera.garden", state_not: "unavailable" },
    ]);
  });

  it("says so when the home has no cameras", () => {
    const layout = cameraWallLayout(
      config(),
      fakeHass({ floors: {} }),
      localize,
    );

    expect(cardsOf(layout)).toEqual([
      { type: "markdown", content: "NO_CAMERAS" },
    ]);
  });
});

interface StrategyClass {
  generate: (config: CameraWallConfig, hass: HomeAssistant) => Promise<Layout>;
  getConfigElement: () => Promise<HTMLElement>;
  getCreateSuggestions: (
    hass: HomeAssistant,
  ) => Promise<{ title: string; icon: string }>;
  shouldRegenerate: (
    config: CameraWallConfig,
    oldHass: HomeAssistant,
    newHass: HomeAssistant,
  ) => boolean;
}

const strategy = cameraWall.element as unknown as StrategyClass;

/** A `hass` whose Spook strings load, each one its key in capitals. */
const withStrings = (loads = true) =>
  makeHass({
    loadBackendTranslation: loads
      ? vi.fn(async () => (key: string) => key.split(".").pop()!.toUpperCase())
      : vi.fn(async () => {
          throw new Error("Offline");
        }),
  });

describe("the strategy", () => {
  it("is a dashboard Home Assistant finds by its type", () => {
    expect(cameraWall.kind).toBe("dashboard-strategy");
    expect(strategyTag(cameraWall)).toBe(
      "ll-strategy-dashboard-spook-camera-wall",
    );
  });

  it("is made again when a registry changes", () => {
    const hass = makeHass();

    for (const key of ["entities", "devices", "areas", "floors"] as const) {
      expect(
        strategy.shouldRegenerate(config(), hass, {
          ...hass,
          [key]: { ...hass[key] },
        }),
      ).toBe(true);
    }
  });

  it("is made again when a camera outside the registries comes or goes", () => {
    const hass = makeHass();
    const withCamera = {
      ...hass,
      states: { ...hass.states, "camera.new": state("camera.new") },
    };

    expect(strategy.shouldRegenerate(config(), hass, withCamera)).toBe(true);
    expect(strategy.shouldRegenerate(config(), withCamera, hass)).toBe(true);
  });

  it("is made again when one camera outside the registries replaces another", () => {
    const hass = makeHass();
    const before = {
      ...hass,
      states: { ...hass.states, "camera.old": state("camera.old") },
    };
    const after = {
      ...hass,
      states: { ...hass.states, "camera.new": state("camera.new") },
    };

    expect(strategy.shouldRegenerate(config(), before, after)).toBe(true);
  });

  it("is made again when a sensor says what it detects", () => {
    const hass = makeHass();
    const starting = { ...hass, states: { ...hass.states } };
    delete starting.states["binary_sensor.front_door_motion"];

    expect(strategy.shouldRegenerate(config(), starting, hass)).toBe(true);
  });

  it("is made again when a camera gets another name", () => {
    const hass = makeHass();
    const renamed = {
      ...hass,
      states: {
        ...hass.states,
        "camera.garden": state("camera.garden", { friendly_name: "Backyard" }),
      },
    };

    expect(strategy.shouldRegenerate(config(), hass, renamed)).toBe(true);
  });

  it("is not made again when a state changes, or another entity comes", () => {
    const hass = makeHass();
    const motion = {
      ...hass,
      states: {
        ...hass.states,
        "binary_sensor.front_door_motion": state(
          "binary_sensor.front_door_motion",
          { device_class: "motion" },
          "on",
        ),
      },
    };
    const newLight = {
      ...hass,
      states: { ...hass.states, "light.new": state("light.new") },
    };

    expect(strategy.shouldRegenerate(config(), hass, hass)).toBe(false);
    expect(strategy.shouldRegenerate(config(), hass, motion)).toBe(false);
    expect(strategy.shouldRegenerate(config(), hass, newLight)).toBe(false);
  });

  it("titles the wall in the language of the frontend", async () => {
    const layout = await strategy.generate(config(), withStrings());

    expect(layout.views[0].title).toBe("TITLE");
  });

  it("still shows without Spook's strings", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const layout = await strategy.generate(config(), withStrings(false));

    expect(layout.views[0].title).toBe("title");
    // Three on the wall, and the front door once more on top.
    expect(cameraCards(layout)).toHaveLength(4);
  });

  it("suggests a name and Spook's own icon for the new dashboard", async () => {
    expect(await strategy.getCreateSuggestions(withStrings())).toEqual({
      title: "TITLE",
      icon: "spook:camera-wall",
    });
  });
});

describe("the editor", () => {
  it("keeps the strings of the language it switched to", async () => {
    const editor = (await strategy.getConfigElement()) as HTMLElement & {
      hass: HomeAssistant;
      setConfig: (config: CameraWallConfig) => void;
    };
    editor.setConfig(config());

    // Dutch is asked first, and arrives last.
    let arriveInDutch: (localize: (key: string) => string) => void = () => {};
    const dutch = makeHass({
      language: "nl",
      loadBackendTranslation: vi.fn(
        () => new Promise((resolve) => (arriveInDutch = resolve)),
      ),
    } as Partial<HomeAssistant>);
    const english = makeHass({
      loadBackendTranslation: vi.fn(async () => () => "English"),
    } as Partial<HomeAssistant>);

    editor.hass = dutch;
    editor.hass = english;
    await vi.waitFor(() =>
      expect(editor.querySelector("ha-form")).not.toBeNull(),
    );
    arriveInDutch(() => "Nederlands");
    await new Promise((resolve) => setTimeout(resolve, 0));

    const form = editor.querySelector("ha-form") as HTMLElement & {
      computeLabel: (field: { name: string }) => string;
    };
    expect(form.computeLabel({ name: "cameras" })).toBe("English");
  });

  it("asks for its strings again after they failed to load", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    logged.mockClear();
    const editor = (await strategy.getConfigElement()) as HTMLElement & {
      hass: HomeAssistant;
      setConfig: (config: CameraWallConfig) => void;
    };
    editor.setConfig(config());

    const offline = withStrings(false);
    editor.hass = offline;
    // The failure is handled before the next `hass` comes along.
    await vi.waitFor(() => expect(logged).toHaveBeenCalled());
    expect(editor.querySelector("ha-form")).toBeNull();

    editor.hass = withStrings();
    await vi.waitFor(() =>
      expect(editor.querySelector("ha-form")).not.toBeNull(),
    );
  });

  it("keeps only what differs from the defaults", () => {
    expect(
      editedConfig(TYPE, {
        type: TYPE,
        cameras: [],
        group_by: "area",
        max_columns: 4,
        camera_view: "live",
        detection_classes: ["motion", "occupancy", "presence"],
        promote_activity: true,
        show_events: false,
        hide_unavailable: false,
      }),
    ).toEqual({ type: TYPE, camera_view: "live", show_events: false });

    expect(
      editedConfig(TYPE, {
        cameras: ["camera.garden"],
        detection_classes: ["motion"],
      }),
    ).toEqual({
      type: TYPE,
      cameras: ["camera.garden"],
      detection_classes: ["motion"],
    });
  });

  it("puts Home Assistant's form in, with the defaults filled in", async () => {
    const editor = (await strategy.getConfigElement()) as HTMLElement & {
      hass: HomeAssistant;
      setConfig: (config: CameraWallConfig) => void;
    };
    expect(editor.localName).toBe(CAMERA_WALL_EDITOR_TAG);

    editor.setConfig(config({ max_columns: 2 }));
    editor.hass = withStrings();
    await vi.waitFor(() =>
      expect(editor.querySelector("ha-form")).not.toBeNull(),
    );

    const form = editor.querySelector("ha-form") as HTMLElement & {
      data: Record<string, unknown>;
      schema: { name: string }[];
      computeLabel: (field: { name: string }) => string;
    };
    expect(form.data).toMatchObject({
      type: TYPE,
      max_columns: 2,
      group_by: "area",
      promote_activity: true,
    });
    expect(form.schema.map((field) => field.name)).toEqual([
      "cameras",
      "group_by",
      "max_columns",
      "camera_view",
      "detection_classes",
      "promote_activity",
      "show_events",
      "hide_unavailable",
    ]);
    expect(form.computeLabel({ name: "cameras" })).toBe("NAME");
  });

  it("tells Home Assistant what changed", async () => {
    const editor = (await strategy.getConfigElement()) as HTMLElement & {
      hass: HomeAssistant;
      setConfig: (config: CameraWallConfig) => void;
    };
    editor.setConfig(config());
    editor.hass = withStrings();
    await vi.waitFor(() =>
      expect(editor.querySelector("ha-form")).not.toBeNull(),
    );

    const changed = vi.fn();
    editor.addEventListener("config-changed", (event) =>
      changed((event as CustomEvent).detail.config),
    );
    editor.querySelector("ha-form")!.dispatchEvent(
      new CustomEvent("value-changed", {
        detail: { value: { type: TYPE, group_by: "floor", max_columns: 4 } },
      }),
    );

    expect(changed).toHaveBeenCalledWith({ type: TYPE, group_by: "floor" });
  });
});

// Last, as `ha-form` stays defined for the rest of the file once it is.
describe("the editor's form", () => {
  it("has Home Assistant define ha-form before the editor shows", async () => {
    const getConfigElement = vi.fn(async () => {
      customElements.define("ha-form", class extends HTMLElement {});
    });
    class ButtonCard extends HTMLElement {
      static getConfigElement = getConfigElement;
    }
    customElements.define("test-button-card", ButtonCard);
    const createCardElement = vi.fn(() => new ButtonCard());
    vi.stubGlobal("loadCardHelpers", async () => ({ createCardElement }));

    try {
      await strategy.getConfigElement();
      await strategy.getConfigElement();
    } finally {
      vi.unstubAllGlobals();
    }

    expect(createCardElement).toHaveBeenCalledWith({ type: "button" });
    expect(getConfigElement).toHaveBeenCalledTimes(1);
    expect(customElements.get("ha-form")).toBeDefined();
  });
});
