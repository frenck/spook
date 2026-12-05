import { describe, expect, it } from "vitest";
import type { HassEntity } from "@spook/shared/hass";
import { activeColour, isActive } from "../src/elements/action-buttons/state";

const entity = (
  entityId: string,
  state: string,
  attributes: Record<string, unknown> = {},
): HassEntity => ({
  entity_id: entityId,
  state,
  attributes,
  last_changed: "",
  last_updated: "",
});

describe("whether an entity is doing its thing", () => {
  it.each([
    ["light.porch", "on", true],
    ["light.porch", "off", false],
    ["light.porch", "unavailable", false],
    ["light.porch", "unknown", false],
    ["cover.garage", "open", true],
    ["cover.garage", "opening", true],
    ["cover.garage", "closed", false],
    ["lock.front_door", "unlocked", true],
    ["lock.front_door", "locked", false],
    ["media_player.living_room", "playing", true],
    ["media_player.living_room", "standby", false],
    ["vacuum.downstairs", "cleaning", true],
    ["vacuum.downstairs", "docked", false],
    ["alarm_control_panel.home", "armed_away", true],
    ["alarm_control_panel.home", "disarmed", false],
    ["person.frenck", "home", true],
    ["person.frenck", "not_home", false],
    ["timer.laundry", "active", true],
    ["timer.laundry", "paused", false],
    // Acknowledged, but not over.
    ["alert.freezer_door", "off", true],
    ["alert.freezer_door", "idle", false],
  ])("%s is %s: %s", (entityId, state, active) => {
    expect(isActive(entity(entityId, state))).toBe(active);
  });
});

describe("the colour a button lights up in", () => {
  it("is the theme's colour for that state, most specific first", () => {
    expect(activeColour(entity("light.porch", "on"))).toBe(
      "var(--state-light-on-color, var(--state-light-active-color, var(--state-active-color, var(--primary-color))))",
    );
  });

  it("takes the device class into account", () => {
    expect(
      activeColour(entity("cover.garage", "open", { device_class: "garage" })),
    ).toMatch(/^var\(--state-cover-garage-open-color, /);
  });

  it("is nothing while it is off", () => {
    expect(activeColour(entity("light.porch", "off"))).toBeUndefined();
  });

  it("is nothing for what Home Assistant does not colour at all", () => {
    // A scene's state is when it last ran: always "on", never coloured.
    expect(
      activeColour(entity("scene.movie", "2026-11-28T20:00:00+00:00")),
    ).toBeUndefined();
    expect(activeColour(entity("sensor.power", "120"))).toBeUndefined();
  });
});
