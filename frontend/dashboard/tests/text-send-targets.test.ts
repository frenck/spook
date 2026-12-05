import { describe, expect, it } from "vitest";
import type { HassEntity } from "@spook/shared/hass";
import {
  lengthOf,
  patternOf,
  refusalOf,
  targetOf,
} from "../src/elements/text-send/targets";

const entity = (
  entityId: string,
  attributes: Record<string, unknown> = {},
): HassEntity => ({
  entity_id: entityId,
  state: "",
  attributes,
  last_changed: "",
  last_updated: "",
});

describe("where a text goes", () => {
  it("sets the value of a text and a text helper", () => {
    expect(targetOf(entity("text.greeting"))).toEqual({
      kind: "value",
      domain: "text",
      service: "set_value",
      field: "value",
    });
    expect(targetOf(entity("input_text.note"))).toMatchObject({
      kind: "value",
      domain: "input_text",
      service: "set_value",
    });
  });

  it("adds an item to a to-do list that can take one", () => {
    expect(
      targetOf(entity("todo.shopping", { supported_features: 15 })),
    ).toEqual({
      kind: "todo",
      domain: "todo",
      service: "add_item",
      field: "item",
    });
  });

  it("leaves a to-do list that cannot add items alone", () => {
    expect(
      targetOf(entity("todo.calendar", { supported_features: 6 })),
    ).toBeUndefined();
    expect(targetOf(entity("todo.calendar"))).toBeUndefined();
  });

  it("sends a message to a notify entity", () => {
    expect(targetOf(entity("notify.phone"))).toEqual({
      kind: "notify",
      domain: "notify",
      service: "send_message",
      field: "message",
    });
  });

  it("announces on a satellite that can, and only then", () => {
    expect(
      targetOf(entity("assist_satellite.kitchen", { supported_features: 3 })),
    ).toEqual({
      kind: "announce",
      domain: "assist_satellite",
      service: "announce",
      field: "message",
    });
    expect(
      targetOf(entity("assist_satellite.kitchen", { supported_features: 2 })),
    ).toBeUndefined();
  });

  it("takes nothing else, a media player neither", () => {
    expect(targetOf(entity("media_player.kitchen"))).toBeUndefined();
    expect(targetOf(entity("light.kitchen"))).toBeUndefined();
  });
});

describe("what a text entity would refuse", () => {
  const rules = (attributes: Record<string, unknown>) =>
    entity("text.code", attributes);

  it("counts characters the way Home Assistant does", () => {
    expect(lengthOf("ghost")).toBe(5);
    expect(lengthOf("👻")).toBe(1);
    expect(refusalOf(rules({ max: 1 }), "👻")).toBeUndefined();
  });

  it("refuses too short and too long, short first", () => {
    expect(refusalOf(rules({ min: 2, max: 4 }), "a")).toEqual({
      reason: "too_short",
      min: 2,
    });
    expect(refusalOf(rules({ min: 2, max: 4 }), "abcde")).toEqual({
      reason: "too_long",
      max: 4,
    });
    expect(refusalOf(rules({ min: 2, max: 4 }), "abc")).toBeUndefined();
  });

  it("only asks the start to match, like Python's re.match", () => {
    const digits = rules({ pattern: "[0-9]+" });

    expect(refusalOf(digits, "123")).toBeUndefined();
    expect(refusalOf(digits, "123abc")).toBeUndefined();
    expect(refusalOf(digits, "abc123")).toEqual({ reason: "pattern" });
  });

  it("is anchored at the start every time it is asked", () => {
    const digits = rules({ pattern: "[0-9]" });

    expect(refusalOf(digits, "1")).toBeUndefined();
    expect(refusalOf(digits, "1")).toBeUndefined();
  });

  it("takes an emoji as one character, like Python", () => {
    expect(refusalOf(rules({ pattern: "^.$" }), "👻")).toBeUndefined();
    expect(refusalOf(rules({ pattern: "[^a]$" }), "👻")).toBeUndefined();
  });

  it("takes a line separator for any character, like Python", () => {
    expect(refusalOf(rules({ pattern: "^.$" }), "\u2028")).toBeUndefined();
    expect(refusalOf(rules({ pattern: "^.$" }), "\u2029")).toBeUndefined();
  });

  it("leaves a backreference to Home Assistant", () => {
    // Python refuses `b` here, JavaScript takes it.
    expect(patternOf("(a)?\\1b$")).toBeUndefined();
    expect(patternOf("(?<x>a)?\\k<x>b$")).toBeUndefined();
    expect(refusalOf(rules({ pattern: "(a)?\\1b$" }), "b")).toBeUndefined();
  });

  it("leaves what Python reads in every script to Home Assistant", () => {
    // Python takes `café` as a word, and refuses Arabic digits as not
    // digits. JavaScript would say the opposite of both.
    expect(patternOf("\\w+$")).toBeUndefined();
    expect(patternOf("\\D+$")).toBeUndefined();
    expect(patternOf("\\s")).toBeUndefined();
    expect(patternOf("\\bghost")).toBeUndefined();
    expect(refusalOf(rules({ pattern: "\\w+$" }), "café")).toBeUndefined();
    expect(refusalOf(rules({ pattern: "\\D+$" }), "١٢٣")).toBeUndefined();
  });

  it("leaves a pattern only Python reads to Home Assistant", () => {
    expect(patternOf("\\d+\\Z")).toBeUndefined();
    expect(patternOf("(?P<year>\\d{4})")).toBeUndefined();
    expect(patternOf("(?i)ghost")).toBeUndefined();
    expect(patternOf("[unclosed")).toBeUndefined();
    expect(patternOf("a{,3}")).toBeUndefined();
    expect(patternOf(null)).toBeUndefined();
    expect(refusalOf(rules({ pattern: "\\d+\\Z" }), "abc")).toBeUndefined();
  });
});
