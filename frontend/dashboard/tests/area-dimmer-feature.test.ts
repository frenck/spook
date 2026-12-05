import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HassEntity, HomeAssistant } from "@spook/shared/hass";
import { fakeHass } from "../../shared/tests/fake-hass";
import definition from "../src/elements/area-dimmer-feature";
import { register } from "../src/registration";

const TAG = "spook-area-dimmer-feature";
const AREA_ID = "living_room";

// What a feature element is to the card that holds it.
type FeatureElement = HTMLElement & {
  hass?: HomeAssistant;
  context?: {
    entity_id?: string;
    area_id?: string;
    exclude_entities?: string[];
  };
  setConfig(config: Record<string, unknown>): void;
  updateComplete: Promise<boolean>;
};

// What Spook reads of Home Assistant's slider.
type Slider = HTMLElement & {
  value?: number;
  disabled: boolean;
  showHandle: boolean;
};

const light = (
  entityId: string,
  state: "on" | "off" | "unavailable",
  attributes: Record<string, unknown> = {},
): HassEntity => ({
  entity_id: entityId,
  state,
  attributes: { supported_color_modes: ["brightness"], ...attributes },
  last_changed: "",
  last_updated: "",
});

/** Four lights: two on at different levels, one off, one that cannot dim. */
const LIVING_ROOM = [
  light("light.ceiling", "on", { brightness: 204 }),
  light("light.reading_lamp", "on", { brightness: 77 }),
  light("light.wall_lamp", "off"),
  light("light.fan_light", "on", { supported_color_modes: ["onoff"] }),
];

const GROUP = light("light.living_room_lights", "on", {
  brightness: 140,
  entity_id: LIVING_ROOM.map((entity) => entity.entity_id),
});

const hassWith = (
  lights: HassEntity[],
  { inArea = lights.map((entity) => entity.entity_id) } = {},
) =>
  fakeHass({
    states: Object.fromEntries(
      lights.map((entity) => [entity.entity_id, entity]),
    ),
    entities: Object.fromEntries(
      lights.map((entity) => [
        entity.entity_id,
        {
          entity_id: entity.entity_id,
          area_id: inArea.includes(entity.entity_id) ? AREA_ID : undefined,
        },
      ]),
    ),
    areas: { [AREA_ID]: { area_id: AREA_ID, name: "Living room" } },
    callService: vi.fn().mockResolvedValue({}),
  });

/** Puts the feature on a page, the way a card does. */
const show = async (
  hass: HomeAssistant,
  context: FeatureElement["context"] = { area_id: AREA_ID },
): Promise<FeatureElement> => {
  const element = document.createElement(TAG) as FeatureElement;
  element.setConfig({ type: `custom:${TAG}` });
  element.hass = hass;
  element.context = context;
  document.body.append(element);
  await element.updateComplete;
  return element;
};

const sliderOf = (element: FeatureElement) =>
  element.shadowRoot!.querySelector<Slider>("ha-control-slider");

/** Lets go of the slider at this value, the way Home Assistant's slider says so. */
const letGo = (slider: Slider, value: number) =>
  slider.dispatchEvent(new CustomEvent("value-changed", { detail: { value } }));

beforeAll(() => {
  register(definition);
});

afterEach(() => {
  document.body.replaceChildren();
});

describe("in the features editor", () => {
  const isSupported = definition.isSupported!;

  it("is listed with the tag the naming rule asks for, without an editor", () => {
    expect(window.customCardFeatures).toContainEqual(
      expect.objectContaining({ type: TAG, configurable: false }),
    );
  });

  it("is offered on an area card of an area with a light that dims", () => {
    expect(isSupported(hassWith(LIVING_ROOM), { area_id: AREA_ID })).toBe(true);
  });

  it("is not offered on an area without one", () => {
    const onOffOnly = hassWith([LIVING_ROOM[3]]);

    expect(isSupported(onOffOnly, { area_id: AREA_ID })).toBe(false);
    expect(isSupported(hassWith([]), { area_id: AREA_ID })).toBe(false);
    expect(isSupported(hassWith(LIVING_ROOM), { area_id: "attic" })).toBe(
      false,
    );
  });

  it("is offered on a tile of a light group, or of a light, that dims", () => {
    const hass = hassWith([...LIVING_ROOM, GROUP]);

    expect(isSupported(hass, { entity_id: GROUP.entity_id })).toBe(true);
    expect(isSupported(hass, { entity_id: "light.wall_lamp" })).toBe(true);
    expect(isSupported(hass, { entity_id: "light.fan_light" })).toBe(false);
    expect(isSupported(hass, { entity_id: "switch.kettle" })).toBe(false);
  });

  it("starts under the type a dashboard uses", () => {
    const element = customElements.get(TAG) as unknown as {
      getStubConfig(): Record<string, unknown>;
      getConfigForm?: unknown;
    };

    expect(element.getStubConfig()).toEqual({ type: `custom:${TAG}` });
    expect(element.getConfigForm).toBeUndefined();
  });
});

describe("on an area card", () => {
  it("stands at the mean of the lights that are on and dim", async () => {
    const slider = sliderOf(await show(hassWith(LIVING_ROOM)))!;

    // (204 + 77) / 2 is 140.5 of 255: 55%. The off one and the one that
    // cannot dim do not drag it down.
    expect(slider.value).toBe(55);
    expect(slider.disabled).toBe(false);
    expect(slider.showHandle).toBe(true);
  });

  it("dims only the lights that are on, through Spook's action", async () => {
    const hass = hassWith(LIVING_ROOM);
    letGo(sliderOf(await show(hass))!, 20);

    expect(hass.callService).toHaveBeenCalledExactlyOnceWith(
      "light",
      "set_brightness",
      { brightness_pct: 20 },
      { entity_id: ["light.ceiling", "light.reading_lamp"] },
    );
  });

  it("sends nothing while the slider is dragged", async () => {
    const hass = hassWith(LIVING_ROOM);
    const slider = sliderOf(await show(hass))!;

    slider.dispatchEvent(
      new CustomEvent("slider-moved", { detail: { value: 30 } }),
    );

    expect(hass.callService).not.toHaveBeenCalled();
  });

  it("is greyed out with every light off, and sends nothing", async () => {
    const hass = hassWith([
      light("light.ceiling", "off"),
      light("light.reading_lamp", "off"),
    ]);
    const slider = sliderOf(await show(hass))!;

    expect(slider.disabled).toBe(true);
    expect(slider.showHandle).toBe(false);
    expect(slider.value).toBeUndefined();

    letGo(slider, 50);
    expect(hass.callService).not.toHaveBeenCalled();
  });

  it("shows nothing in an area without a light that dims", async () => {
    const element = await show(hassWith([LIVING_ROOM[3]]));

    expect(sliderOf(element)).toBeNull();
  });

  it("leaves out the lights of other areas, and the ones the card leaves out", async () => {
    const hass = hassWith(LIVING_ROOM, {
      inArea: ["light.ceiling", "light.reading_lamp"],
    });
    const element = await show(hass, {
      area_id: AREA_ID,
      exclude_entities: ["light.reading_lamp"],
    });

    // Only the ceiling: 204 of 255.
    expect(sliderOf(element)!.value).toBe(80);
  });

  it("leaves out hidden lights, and configuration ones", async () => {
    const hass = hassWith(LIVING_ROOM);
    hass.entities["light.ceiling"].hidden = true;
    hass.entities["light.reading_lamp"].entity_category = "config";

    const slider = sliderOf(await show(hass))!;

    // Only the wall lamp is left that dims, and it is off.
    expect(slider.disabled).toBe(true);
  });

  it("finds a light by the area of its device", async () => {
    const hass = hassWith([LIVING_ROOM[0]], { inArea: [] });
    hass.entities["light.ceiling"].device_id = "lamp";
    hass.devices = { lamp: { id: "lamp", area_id: AREA_ID } };

    expect(sliderOf(await show(hass))!.value).toBe(80);
  });

  it("counts a light once, also when its group is in the area too", async () => {
    const hass = hassWith([...LIVING_ROOM, GROUP]);
    letGo(sliderOf(await show(hass))!, 40);

    expect(hass.callService).toHaveBeenCalledWith(
      "light",
      "set_brightness",
      { brightness_pct: 40 },
      { entity_id: ["light.ceiling", "light.reading_lamp"] },
    );
  });

  it("keeps a light the card leaves out out, also when a group brings it in", async () => {
    const hass = hassWith([...LIVING_ROOM, GROUP]);
    const element = await show(hass, {
      area_id: AREA_ID,
      exclude_entities: ["light.reading_lamp"],
    });
    const slider = sliderOf(element)!;

    // Only the ceiling: 204 of 255.
    expect(slider.value).toBe(80);

    letGo(slider, 40);
    expect(hass.callService).toHaveBeenCalledExactlyOnceWith(
      "light",
      "set_brightness",
      { brightness_pct: 40 },
      { entity_id: ["light.ceiling"] },
    );
  });

  it("follows the lights as they change", async () => {
    const hass = hassWith(LIVING_ROOM);
    const element = await show(hass);

    element.hass = {
      ...hass,
      states: {
        ...hass.states,
        "light.reading_lamp": light("light.reading_lamp", "off"),
      },
    };
    await element.updateComplete;

    expect(sliderOf(element)!.value).toBe(80);
  });
});

describe("on a tile", () => {
  it("dims the members of a group that are on, not the group itself", async () => {
    const hass = hassWith([...LIVING_ROOM, GROUP]);
    const slider = sliderOf(await show(hass, { entity_id: GROUP.entity_id }))!;

    expect(slider.value).toBe(55);

    letGo(slider, 70);
    expect(hass.callService).toHaveBeenCalledExactlyOnceWith(
      "light",
      "set_brightness",
      { brightness_pct: 70 },
      { entity_id: ["light.ceiling", "light.reading_lamp"] },
    );
  });

  it("shows what the group itself says, like Home Assistant's own slider", async () => {
    // A group in a group: Home Assistant averages its direct members, so
    // the group says 128 where the lights behind it average to more.
    const inner = light("light.inner", "on", {
      brightness: 255,
      entity_id: ["light.ceiling", "light.reading_lamp"],
    });
    const outer = light("light.outer", "on", {
      brightness: 128,
      entity_id: ["light.inner", "light.wall_lamp"],
    });
    const hass = hassWith([
      light("light.ceiling", "on", { brightness: 255 }),
      light("light.reading_lamp", "on", { brightness: 255 }),
      light("light.wall_lamp", "on", { brightness: 1 }),
      inner,
      outer,
    ]);

    const slider = sliderOf(await show(hass, { entity_id: "light.outer" }))!;

    expect(slider.value).toBe(50);
  });

  it("opens up a group in a group, and one that holds itself", async () => {
    const inner = light("light.inner", "on", {
      entity_id: ["light.ceiling", "light.inner", "light.outer"],
    });
    const outer = light("light.outer", "on", {
      group_entities: ["light.inner", "light.reading_lamp"],
    });
    const hass = hassWith([...LIVING_ROOM, inner, outer]);

    letGo(sliderOf(await show(hass, { entity_id: "light.outer" }))!, 10);

    expect(hass.callService).toHaveBeenCalledWith(
      "light",
      "set_brightness",
      { brightness_pct: 10 },
      { entity_id: ["light.reading_lamp", "light.ceiling"] },
    );
  });

  it("is a brightness slider that never turns a light on", async () => {
    const hass = hassWith(LIVING_ROOM);
    const slider = sliderOf(
      await show(hass, { entity_id: "light.wall_lamp" }),
    )!;

    expect(slider.disabled).toBe(true);
    letGo(slider, 50);
    expect(hass.callService).not.toHaveBeenCalled();
  });

  it("is greyed out for a light that is unavailable", async () => {
    const hass = hassWith([light("light.ceiling", "unavailable")]);
    const slider = sliderOf(await show(hass, { entity_id: "light.ceiling" }))!;

    expect(slider.disabled).toBe(true);
  });

  it("shows nothing on a light that cannot dim", async () => {
    const element = await show(hassWith(LIVING_ROOM), {
      entity_id: "light.fan_light",
    });

    expect(sliderOf(element)).toBeNull();
  });
});
