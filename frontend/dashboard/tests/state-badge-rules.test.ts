import { describe, expect, it } from "vitest";
import type { HassEntity } from "@spook/shared/hass";
import {
  cssColour,
  holdingRule,
  normalColour,
  numericState,
  ruleColour,
  ruleHolds,
  type StateRule,
} from "../src/elements/state-badge/rules";

const entity = (entityId: string, state: string): HassEntity => ({
  entity_id: entityId,
  state,
  attributes: {},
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
      "var(--state-inactive-color)",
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
