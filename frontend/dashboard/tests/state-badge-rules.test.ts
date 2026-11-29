import { describe, expect, it } from "vitest";
import type { HassEntity } from "@spook/shared/hass";
import {
  cssColour,
  normalColour,
  ruleColour,
} from "../src/elements/state-badge/colour";
import {
  holdingRule,
  numericState,
  ruleHolds,
  type StateRule,
} from "../src/elements/state-badge/rules";

const entity = (
  entityId: string,
  state: string,
  attributes: Record<string, unknown> = {},
): HassEntity => ({
  entity_id: entityId,
  state,
  attributes,
  last_changed: "2026-11-29T12:00:00+00:00",
  last_updated: "2026-11-29T12:00:00+00:00",
});

const temperature = (state: string) =>
  entity("sensor.living_room_temperature", state);
const door = (state: string) => entity("binary_sensor.front_door", state);

describe("a state that is a number", () => {
  it.each([
    ["21.5", 21.5],
    ["-3", -3],
    ["0", 0],
  ])("reads %s as %s", (state, value) => {
    expect(numericState(state)).toBe(value);
  });

  it.each(["", " ", "unavailable", "unknown", "on", "21,5", "NaN", "Infinity"])(
    "is not %j",
    (state) => {
      expect(numericState(state)).toBeUndefined();
    },
  );
});

describe("a rule", () => {
  it("on state holds for that state, or one of a list", () => {
    expect(ruleHolds({ state: "on" }, door("on"))).toBe(true);
    expect(ruleHolds({ state: "on" }, door("off"))).toBe(false);
    expect(ruleHolds({ state: ["on", "open"] }, door("open"))).toBe(true);
  });

  it("on state_not holds for every other state", () => {
    expect(ruleHolds({ state_not: "off" }, door("on"))).toBe(true);
    expect(ruleHolds({ state_not: "off" }, door("off"))).toBe(false);
    expect(
      ruleHolds({ state_not: ["off", "unavailable"] }, door("unavailable")),
    ).toBe(false);
  });

  it("on above holds only over it, not at it", () => {
    expect(ruleHolds({ above: 25 }, temperature("25.1"))).toBe(true);
    expect(ruleHolds({ above: 25 }, temperature("25"))).toBe(false);
    expect(ruleHolds({ above: 25 }, temperature("12"))).toBe(false);
  });

  it("on below holds only under it, not at it", () => {
    expect(ruleHolds({ below: 18 }, temperature("17.9"))).toBe(true);
    expect(ruleHolds({ below: 18 }, temperature("18"))).toBe(false);
  });

  it("on above and below holds in between", () => {
    const between: StateRule = { above: 18, below: 25 };

    expect(ruleHolds(between, temperature("21"))).toBe(true);
    expect(ruleHolds(between, temperature("18"))).toBe(false);
    expect(ruleHolds(between, temperature("26"))).toBe(false);
  });

  it.each(["unavailable", "unknown", "", "high"])(
    "on a number does not hold for %j, and does not throw",
    (state) => {
      expect(ruleHolds({ above: -1000 }, temperature(state))).toBe(false);
      expect(ruleHolds({ below: 1000 }, temperature(state))).toBe(false);
    },
  );

  it("on unavailable or unknown holds for both", () => {
    const gone: StateRule = { state: ["unavailable", "unknown"] };

    expect(ruleHolds(gone, temperature("unavailable"))).toBe(true);
    expect(ruleHolds(gone, temperature("unknown"))).toBe(true);
    expect(ruleHolds(gone, temperature("21"))).toBe(false);
  });

  it("holds only when everything in it holds", () => {
    const rule: StateRule = { state_not: "unavailable", below: 10 };

    expect(ruleHolds(rule, temperature("5"))).toBe(true);
    expect(ruleHolds(rule, temperature("15"))).toBe(false);
  });

  it("treats a cleared state picker as not asking about the state", () => {
    // Clearing the last state in the editor leaves an empty list behind.
    expect(ruleHolds({ state: [], above: 25 }, temperature("27"))).toBe(true);
    expect(ruleHolds({ state_not: [], color: "red" }, temperature("27"))).toBe(
      false,
    );
    expect(ruleHolds({ state: [], state_not: [] }, temperature("27"))).toBe(
      false,
    );
  });

  it("reads a state written as a number as that state", () => {
    expect(ruleHolds({ state: 3 }, entity("input_select.mode", "3"))).toBe(
      true,
    );
    expect(
      ruleHolds({ state_not: [3] }, entity("input_select.mode", "3")),
    ).toBe(false);
  });

  it("without a condition never holds: it is still being made", () => {
    expect(
      ruleHolds({ icon: "mdi:alert", color: "red" }, temperature("21")),
    ).toBe(false);
  });
});

describe("the rules of a badge", () => {
  const rules: StateRule[] = [
    { above: 30, color: "red" },
    { above: 25, color: "orange" },
    { below: 18, color: "blue" },
  ];

  it("go first to last, and the first that holds wins", () => {
    expect(holdingRule(rules, temperature("31"))).toBe(rules[0]);
    expect(holdingRule(rules, temperature("27"))).toBe(rules[1]);
    expect(holdingRule(rules, temperature("12"))).toBe(rules[2]);
  });

  it("give nothing when none holds", () => {
    expect(holdingRule(rules, temperature("21"))).toBeUndefined();
    expect(holdingRule(rules, temperature("unavailable"))).toBeUndefined();
    expect(holdingRule(undefined, temperature("21"))).toBeUndefined();
    expect(holdingRule([], temperature("21"))).toBeUndefined();
  });
});

describe("the colour", () => {
  it("of a theme colour is the theme's variable", () => {
    expect(cssColour("red")).toBe("var(--red-color)");
    expect(cssColour("primary")).toBe("var(--primary-color)");
    expect(cssColour("light-blue")).toBe("var(--light-blue-color)");
  });

  it("of anything else is that colour, like core's badge allows", () => {
    expect(cssColour("#ff8800")).toBe("#ff8800");
    expect(cssColour("rebeccapurple")).toBe("rebeccapurple");
  });

  it("of a rule is its own, also while the entity is off", () => {
    expect(ruleColour({ state: "off", color: "green" }, door("off"))).toBe(
      "var(--green-color)",
    );
  });

  it("of a rule without one, or with state, is the normal one", () => {
    const normal = normalColour(door("on"), undefined);

    expect(ruleColour({ state: "on" }, door("on"), undefined)).toBe(normal);
    expect(ruleColour({ state: "on", color: "state" }, door("on"))).toBe(
      normal,
    );
  });

  it("without a rule follows the state, like core's entity badge", () => {
    expect(normalColour(door("on"), undefined)).toContain(
      "--state-binary_sensor-on-color",
    );
    expect(normalColour(door("off"), undefined)).toBe(
      "var(--state-binary_sensor-off-color, var(--state-binary_sensor-inactive-color, var(--state-inactive-color)))",
    );
    expect(normalColour(temperature("21"), undefined)).toBe(
      "var(--primary-color)",
    );
  });

  it("without a rule, but chosen, shows only while the entity is on", () => {
    expect(normalColour(door("on"), "amber")).toBe("var(--amber-color)");
    expect(normalColour(door("off"), "amber")).toBe(
      "var(--state-inactive-color)",
    );
  });
});

describe("the colour without a rule, like core's entity badge", () => {
  it("is the unavailable colour while unavailable, for any entity", () => {
    expect(normalColour(temperature("unavailable"))).toBe(
      "var(--state-unavailable-color)",
    );
    expect(normalColour(door("unavailable"))).toBe(
      "var(--state-unavailable-color)",
    );
  });

  it("follows the level of a battery", () => {
    const battery = (level: string) =>
      entity("sensor.phone_battery", level, { device_class: "battery" });

    expect(normalColour(battery("85"))).toBe(
      "var(--state-sensor-battery-high-color)",
    );
    expect(normalColour(battery("45"))).toBe(
      "var(--state-sensor-battery-medium-color)",
    );
    expect(normalColour(battery("12"))).toBe(
      "var(--state-sensor-battery-low-color)",
    );
  });

  it("takes the device class first, then the state, then active or not", () => {
    expect(
      normalColour(
        entity("binary_sensor.front_door", "on", { device_class: "door" }),
      ),
    ).toBe(
      "var(--state-binary_sensor-door-on-color, var(--state-binary_sensor-on-color, var(--state-binary_sensor-active-color, var(--state-active-color))))",
    );
  });

  it("keeps a device class to a variable name", () => {
    const odd = entity("binary_sensor.odd", "on", {
      device_class: "door); color: red; --x: (",
    });

    expect(normalColour(odd)).toContain(
      "var(--state-binary_sensor-door_color_red_x_-on-color,",
    );
  });

  it("counts a scene that never ran as on, like core", () => {
    // Its state is when it last ran: unknown only means not yet.
    expect(normalColour(entity("scene.movie_night", "unknown"))).toBe(
      "var(--primary-color)",
    );
    expect(normalColour(entity("scene.movie_night", "unknown"), "teal")).toBe(
      "var(--teal-color)",
    );
    expect(normalColour(entity("scene.movie_night", "unavailable"))).toBe(
      "var(--state-unavailable-color)",
    );
  });

  it("colours a group as what it holds", () => {
    const group = entity("group.downstairs", "on", {
      entity_id: ["light.kitchen", "light.hall"],
    });

    expect(normalColour(group)).toContain("--state-light-on-color");
  });

  it("shows the color of a light, made easier to see", () => {
    const light = (rgb: number[]) =>
      entity("light.desk", "on", { rgb_color: rgb });

    expect(normalColour(light([255, 0, 0]))).toBe("rgb(255, 0, 0)");
    // Nearly white is dimmed, pale goes more saturated.
    expect(normalColour(light([255, 255, 250]))).toBe("rgb(225, 225, 221)");
    expect(normalColour(light([255, 200, 200]))).toBe("rgb(255, 153, 153)");
  });

  it("leaves the rule's own colour alone", () => {
    expect(
      ruleColour({ above: 10, color: "red" }, temperature("unavailable")),
    ).toBe("var(--red-color)");
  });
});
