import { describe, expect, it } from "vitest";
import type { HassEntity } from "@spook/shared/hass";
import {
  durationToSeconds,
  extendsBeyondDuration,
  formatAdjustment,
  nextTurn,
  refusalOf,
  timeRemaining,
  usableAdjustments,
} from "../src/elements/timer-adjust/adjustments";

const NOW = Date.parse("2026-11-29T12:00:00Z");
const NEW = "2026.12.0";
const OLD = "2026.11.3";

/** A timer of ten minutes with this many seconds left. */
const running = (left: number, duration = "0:10:00"): HassEntity => ({
  entity_id: "timer.tea",
  state: "active",
  attributes: {
    duration,
    // What Home Assistant keeps from when it started, not what is left now.
    remaining: duration,
    finishes_at: new Date(NOW + left * 1000).toISOString(),
  },
  last_changed: "",
  last_updated: "",
});

const timer = (state: string, remaining?: string): HassEntity => ({
  entity_id: "timer.tea",
  state,
  attributes: { duration: "0:10:00", ...(remaining ? { remaining } : {}) },
  last_changed: "",
  last_updated: "",
});

const adjustment = (seconds: number) => ({ duration: "", seconds });

describe("durations", () => {
  it("reads them the way Home Assistant writes them", () => {
    expect(durationToSeconds("0:10:00")).toBe(600);
    expect(durationToSeconds("25:00:00")).toBe(90000);
    expect(durationToSeconds("00:05")).toBe(300);
    expect(durationToSeconds("-00:01:00")).toBe(-60);
    expect(durationToSeconds("+00:01:00")).toBe(60);
    expect(durationToSeconds("ten minutes")).toBeUndefined();
    expect(durationToSeconds(60)).toBeUndefined();
  });

  it("orders the buttons from most taken off to most added, each once", () => {
    expect(
      usableAdjustments(["00:05:00", "-00:01:00", "0:05:00", "00:00:00", "x"]),
    ).toEqual([
      { duration: "-00:01:00", seconds: -60 },
      { duration: "00:05:00", seconds: 300 },
    ]);
  });

  it("starts with minus one, plus one and plus five minutes", () => {
    expect(usableAdjustments(undefined).map((a) => a.seconds)).toEqual([
      -60, 60, 300,
    ]);
  });

  it("says them in the language of the frontend, with a sign", () => {
    expect(formatAdjustment("en", 300, "short")).toBe("+5 min");
    expect(formatAdjustment("en", -60, "short")).toBe("-1 min");
    expect(formatAdjustment("en", 30, "narrow")).toBe("+30s");
    expect(formatAdjustment("en", 3600, "long")).toBe("+1 hour");
    expect(formatAdjustment("en", -60, "long", false)).toBe("1 minute");
    expect(formatAdjustment("nl", 300, "long")).toBe("+5 minuten");
  });
});

describe("what Home Assistant does", () => {
  it("lets a timer run past its duration from 2026.12 on", () => {
    expect(extendsBeyondDuration("2026.12.0b0")).toBe(true);
    expect(extendsBeyondDuration("2026.12.0.dev0")).toBe(true);
    expect(extendsBeyondDuration("2027.1.0")).toBe(true);
    expect(extendsBeyondDuration("2026.11.3")).toBe(false);
    expect(extendsBeyondDuration("2026.8.0")).toBe(false);
    expect(extendsBeyondDuration(undefined)).toBe(true);
  });

  it("counts down from when it finishes, like the tile does", () => {
    expect(timeRemaining(running(90), NOW)).toBe(90);
    expect(timeRemaining(running(-5), NOW)).toBe(0);
    expect(timeRemaining(timer("paused", "0:03:20"), NOW)).toBe(200);
    expect(timeRemaining(timer("idle"), NOW)).toBeUndefined();
  });
});

describe("refusals", () => {
  it("changes only a running timer", () => {
    for (const state of ["paused", "idle"]) {
      expect(refusalOf(timer(state, "0:03:00"), adjustment(60), NOW, NEW)).toBe(
        "not_running",
      );
    }
    expect(refusalOf(timer("unavailable"), adjustment(60), NOW, NEW)).toBe(
      "unavailable",
    );
  });

  it("does not take off what would finish it", () => {
    expect(refusalOf(running(90), adjustment(-60), NOW, NEW)).toBeUndefined();
    expect(refusalOf(running(60), adjustment(-60), NOW, NEW)).toBe(
      "too_little_left",
    );
    expect(refusalOf(running(45), adjustment(-60), NOW, NEW)).toBe(
      "too_little_left",
    );
  });

  it("adds any time from 2026.12 on, also past the duration", () => {
    expect(refusalOf(running(599), adjustment(300), NOW, NEW)).toBeUndefined();
  });

  it("adds no more than what ran already before 2026.12", () => {
    // Ten minutes, one minute and a half gone.
    expect(refusalOf(running(510), adjustment(60), NOW, OLD)).toBeUndefined();
    expect(refusalOf(running(510), adjustment(90), NOW, OLD)).toBeUndefined();
    expect(refusalOf(running(510), adjustment(300), NOW, OLD)).toBe(
      "beyond_duration",
    );
  });
});

describe("when to look again", () => {
  it("looks when the first button would turn off", () => {
    const adjustments = usableAdjustments(["-00:01:00", "-00:05:00"]);
    // Five minutes off turns off at five left, one minute off at one left.
    expect(nextTurn(running(400), adjustments, NOW, NEW)).toBe(100_000);
    expect(nextTurn(running(200), adjustments, NOW, NEW)).toBe(140_000);
    expect(nextTurn(running(30), adjustments, NOW, NEW)).toBeUndefined();
  });

  it("looks when a button would turn on before 2026.12", () => {
    // Five minutes fit once five minutes ran: at five left.
    const adjustments = usableAdjustments(["00:05:00"]);
    expect(nextTurn(running(540), adjustments, NOW, OLD)).toBe(240_000);
    expect(nextTurn(running(540), adjustments, NOW, NEW)).toBeUndefined();
  });

  it("counts what is on its way off for the next look", () => {
    const adjustments = usableAdjustments(["-00:01:00"]);
    expect(nextTurn(running(122), adjustments, NOW, NEW, 60)).toBe(2_000);
  });

  it("does not look while the timer stands still", () => {
    expect(
      nextTurn(
        timer("paused", "0:05:00"),
        usableAdjustments(undefined),
        NOW,
        NEW,
      ),
    ).toBeUndefined();
  });
});
