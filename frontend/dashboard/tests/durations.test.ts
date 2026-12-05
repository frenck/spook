import { describe, expect, it } from "vitest";
import {
  DEFAULT_DURATIONS,
  formatDuration,
  toSeconds,
  usableDurations,
} from "../src/elements/automation-actions/durations";

describe("toSeconds", () => {
  it("reads a duration the way Home Assistant writes one", () => {
    expect(toSeconds("01:30:00")).toBe(5400);
    expect(toSeconds("00:00:30")).toBe(30);
    expect(toSeconds("24:00:00")).toBe(86400);
    // Seconds are optional, as they are for Home Assistant.
    expect(toSeconds("00:15")).toBe(900);
  });

  it("turns down what Spook's actions would turn down", () => {
    expect(toSeconds("00:00:00")).toBeUndefined();
    expect(toSeconds("an hour")).toBeUndefined();
    expect(toSeconds(3600)).toBeUndefined();
    expect(toSeconds(undefined)).toBeUndefined();
  });
});

describe("usableDurations", () => {
  it("puts them shortest first, each once, and leaves out the broken ones", () => {
    expect(
      usableDurations(["04:00:00", "00:30:00", "nope", "0:30:00", "00:00:00"]),
    ).toEqual(["00:30:00", "04:00:00"]);
  });

  it("falls back to the defaults without a list", () => {
    expect(usableDurations(undefined)).toEqual(DEFAULT_DURATIONS);
    expect(usableDurations("01:00:00")).toEqual(DEFAULT_DURATIONS);
  });

  it("keeps an empty list empty, for a feature with only Run", () => {
    expect(usableDurations([])).toEqual([]);
  });
});

describe("formatDuration", () => {
  it("says it in the biggest unit that fits", () => {
    expect(formatDuration("en", "00:15:00", "long")).toBe("15 minutes");
    expect(formatDuration("en", "04:00:00", "long")).toBe("4 hours");
    expect(formatDuration("en", "24:00:00", "long")).toBe("1 day");
    expect(formatDuration("en", "01:30:00", "long")).toBe("90 minutes");
  });

  it("says it in the language of the frontend", () => {
    expect(formatDuration("nl", "04:00:00", "long")).toBe("4 uur");
  });

  it("shows the duration as written for a language nobody knows", () => {
    expect(formatDuration("not a language!", "04:00:00", "long")).toBe(
      "04:00:00",
    );
  });
});
