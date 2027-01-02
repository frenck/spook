import type { HappinessMove } from "@spook/shared/websocket/happiness-list-moves";
import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RETRY_AFTER } from "../src/composables/rules";
import {
  chartFloor,
  chartPoints,
  deltaOf,
  reasonsOf,
  stepPaths,
} from "../src/timeline";
import { check, happiness, homeAssistant, mountPanel } from "./home-assistant";

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

/** A move of the number, from 100 to 74, unless told otherwise. */
const move = (overrides: Partial<HappinessMove> = {}): HappinessMove => ({
  at: "2026-12-01T12:00:00+00:00",
  started: false,
  number: 74,
  previous: 100,
  model_version: 1,
  previous_model_version: 1,
  checks: [],
  ...overrides,
});

const STARTED = move({
  at: "2026-11-01T12:00:00+00:00",
  started: true,
  number: 100,
  previous: null,
  previous_model_version: null,
});

describe("reasonsOf", () => {
  it("says the start, and nothing else, for the first move", () => {
    expect(reasonsOf(STARTED)).toEqual([{ reason: "started" }]);
  });

  it("names what each check did", () => {
    const checks = [
      { check: "a", from: "passed", to: "failed" },
      { check: "b", from: "failed", to: "passed" },
      { check: "c", from: "failed", to: "off" },
      { check: "d", from: "off", to: "failed" },
      { check: "e", from: "failed", to: "ignored" },
      { check: "f", from: "passed", to: "could_not_look" },
      { check: "g", from: "failed", to: "nothing_to_look_at" },
      { check: "h", from: "failed", to: "failed", worse: true },
      { check: "i", from: "failed", to: "failed", worse: false },
      { check: "j", from: null, to: "passed" },
      { check: "k", from: "failed", to: null },
    ] as HappinessMove["checks"];

    expect(
      reasonsOf(move({ checks })).map(({ reason, check }) => [check, reason]),
    ).toEqual([
      ["a", "failed"],
      ["b", "passed"],
      ["c", "switched_off"],
      ["d", "switched_on"],
      ["e", "ignored"],
      ["f", "could_not_look"],
      ["g", "nothing_to_look_at"],
      ["h", "worse"],
      ["i", "better"],
      ["j", "added"],
      ["k", "removed"],
    ]);
  });

  it("puts a new model version first, with its version", () => {
    const reasons = reasonsOf(
      move({
        model_version: 2,
        previous_model_version: 1,
        checks: [{ check: "a", from: null, to: "failed" }],
      }),
    );

    expect(reasons.map(({ reason }) => reason)).toEqual(["model", "added"]);
    expect(reasons[0]!.version).toBe(2);
  });

  it("folds checks that only started or stopped applying into one line", () => {
    const checks = [
      { check: "a", from: "nothing_to_look_at", to: "passed" },
      { check: "b", from: "nothing_to_look_at", to: "failed" },
      { check: "c", from: "nothing_to_look_at", to: "passed" },
      { check: "d", from: "passed", to: "nothing_to_look_at" },
    ] as HappinessMove["checks"];

    expect(
      reasonsOf(move({ checks })).map(({ reason, check, count }) => [
        reason,
        check ?? count,
      ]),
    ).toEqual([
      ["failed", "b"],
      ["now_apply", 2],
      ["no_longer_apply", 1],
    ]);
  });

  it("says the number moved when nothing else says why", () => {
    expect(reasonsOf(move())).toEqual([{ reason: "number" }]);
  });

  it("does not trip over a state of a newer Spook", () => {
    const checks = [
      { check: "a", from: "passed", to: "dozing" },
    ] as unknown as HappinessMove["checks"];

    expect(reasonsOf(move({ checks }))[0]!.reason).toBe("moved");
  });
});

describe("deltaOf", () => {
  it("is the difference, or null when one side has no number", () => {
    expect(deltaOf(move())).toBe(-26);
    expect(deltaOf(STARTED)).toBeNull();
    expect(deltaOf(move({ number: null }))).toBeNull();
  });
});

describe("the chart", () => {
  const NOW = new Date("2026-12-02T12:00:00+00:00");

  it("runs the last number up to now", () => {
    const points = chartPoints([STARTED, move()], NOW);

    expect(points.map((point) => point.number)).toEqual([100, 74, 74]);
    expect(points[points.length - 1]!.at).toBe(NOW.getTime());
  });

  it("starts at a round ten under the lowest number", () => {
    expect(chartFloor(chartPoints([STARTED, move()], NOW))).toBe(70);
    expect(chartFloor(chartPoints([STARTED, move({ number: 70 })], NOW))).toBe(
      60,
    );
    expect(chartFloor(chartPoints([move({ number: 3 })], NOW))).toBe(0);
    expect(chartFloor([])).toBe(0);
    // A number no score can be still leaves the chart room to draw.
    expect(chartFloor(chartPoints([move({ number: 150 })], NOW))).toBe(90);
  });

  it("steps, and leaves a gap where there was no number", () => {
    const points = [
      { at: 0, number: 100 },
      { at: 10, number: 50 },
      { at: 20, number: null },
      { at: 30, number: 100 },
      { at: 40, number: 100 },
    ];

    expect(stepPaths(points, 40, 100, 0)).toEqual([
      "M0.0 0.0 H10.0 V50.0 H20.0",
      "M30.0 0.0 H40.0 V0.0",
    ]);
  });
});

describe("the timeline page", () => {
  it("shows the moves, the newest first, with why", async () => {
    const { hass, state } = homeAssistant();
    state.happiness = happiness(
      { low_disk_space: check({ lens: "system", state: "failed", gain: 26 }) },
      { number: 74, total: 100, mood: "uneasy" },
    );
    state.moves = [
      STARTED,
      move({
        checks: [{ check: "low_disk_space", from: "passed", to: "failed" }],
      }),
    ];

    const { wrapper } = await mountPanel(hass, "/timeline");

    expect(wrapper.find("[data-chart]").exists()).toBe(true);
    const moves = wrapper.findAll("[data-move]");
    expect(moves).toHaveLength(2);
    expect(moves[0]!.find("[data-move-number]").text()).toBe("74");
    expect(moves[0]!.find("[data-move-delta]").text()).toBe("-26");
    expect(moves[0]!.find("[data-reason]").text()).toContain(
      '<component.spook.config_panel.happiness.timeline.reasons.failed {"check":"<component.spook.config_panel.happiness.checks.low_disk_space.name>","version":"","count":""}>',
    );
    expect(moves[1]!.find("[data-reason]").text()).toContain(
      "happiness.timeline.reasons.started",
    );
  });

  it("keeps the chart left to right, with each date as one piece", async () => {
    const { hass, state } = homeAssistant();
    state.happiness = happiness({});
    state.moves = [STARTED, move()];

    const { wrapper } = await mountPanel(hass, "/timeline");

    expect(wrapper.find("[data-chart]").attributes("direction")).toBe("ltr");
    for (const date of ["[data-chart-from]", "[data-chart-to]"]) {
      expect(wrapper.find(date).text()).toMatch(/^\u2068.+\u2069$/);
    }
  });

  it("shows the line of a new model version", async () => {
    const { hass, state } = homeAssistant();
    state.happiness = happiness({});
    state.moves = [
      STARTED,
      move({ number: 100, previous: 100, model_version: 2 }),
    ];

    const { wrapper } = await mountPanel(hass, "/timeline");

    expect(wrapper.find("[data-model-version]").text()).toContain(
      "<component.spook.config_panel.happiness.timeline.model_versions.2>",
    );
  });

  it("asks again when the happiness moves", async () => {
    const { hass, state, fireHappiness, callWS } = homeAssistant();
    state.happiness = happiness({});
    state.moves = [STARTED];

    const { wrapper } = await mountPanel(hass, "/timeline");
    expect(wrapper.findAll("[data-move]")).toHaveLength(1);

    state.moves = [STARTED, move()];
    fireHappiness({ happiness: happiness({}, { number: 74 }) });
    await flushPromises();

    expect(wrapper.findAll("[data-move]")).toHaveLength(2);
    expect(
      callWS.mock.calls.filter(
        ([message]) => message.type === "spook/happiness/list_moves",
      ),
    ).toHaveLength(2);
  });

  it("asks again once Spook is back, also while it has no word yet", async () => {
    vi.useFakeTimers();
    const { hass, state, fireHappiness } = homeAssistant();
    state.refuseMoves = { code: "not_loaded", message: "Not now" };

    const { wrapper } = await mountPanel(hass, "/timeline");
    fireHappiness({ not_loaded: true });
    await flushPromises();
    expect(wrapper.find("[data-timeline]").exists()).toBe(false);

    // Back, with no word yet: the happiness is null before and after, and
    // only the problem going away says Spook is back.
    state.refuseMoves = undefined;
    state.moves = [STARTED];
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(wrapper.findAll("[data-move]")).toHaveLength(1);
  });

  it("asks again by itself while Spook is not loaded", async () => {
    vi.useFakeTimers();
    const { hass, state } = homeAssistant();
    state.happiness = happiness({});
    state.refuseMoves = { code: "not_loaded", message: "Not now" };

    const { wrapper } = await mountPanel(hass, "/timeline");
    expect(wrapper.find("[data-timeline]").exists()).toBe(false);

    // Nothing else changes: the happiness stays as it is.
    state.refuseMoves = undefined;
    state.moves = [STARTED];
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(wrapper.findAll("[data-move]")).toHaveLength(1);
  });

  it("asks again after a reconnect, also when the happiness is as it was", async () => {
    const { hass, state } = homeAssistant();
    state.refuseMoves = { code: "failed", message: "Gone" };

    const { wrapper } = await mountPanel(hass, "/timeline");
    expect(wrapper.find("[data-timeline]").exists()).toBe(false);

    state.refuseMoves = undefined;
    state.moves = [STARTED];
    for (const [event, listener] of vi.mocked(hass.connection.addEventListener)
      .mock.calls) {
      if (event === "ready") {
        (listener as () => void)();
      }
    }
    await flushPromises();

    expect(wrapper.findAll("[data-move]")).toHaveLength(1);
  });

  it("writes when in the person's time zone and hours", async () => {
    const { hass, state } = homeAssistant();
    hass.locale = { language: "en", time_format: "12", time_zone: "server" };
    hass.config = { time_zone: "Asia/Tokyo" };
    state.happiness = happiness({});
    // Noon in UTC is 9 in the evening in Tokyo.
    state.moves = [STARTED, move()];

    const { wrapper } = await mountPanel(hass, "/timeline");

    expect(wrapper.find("[data-move] time").text()).toContain("9:00 PM");
  });

  it("says when there is nothing yet", async () => {
    const { hass, state } = homeAssistant();
    state.happiness = happiness({});

    const { wrapper } = await mountPanel(hass, "/timeline");

    expect(wrapper.find("[data-timeline-empty]").exists()).toBe(true);
    expect(wrapper.find("[data-chart]").exists()).toBe(false);
  });

  it("says when Spook is not loaded", async () => {
    const { hass, state } = homeAssistant();
    state.refuseMoves = { code: "not_loaded", message: "Not now" };

    const { wrapper } = await mountPanel(hass, "/timeline");

    expect(wrapper.text()).toContain("happiness.problems.not_loaded");
    expect(wrapper.find("[data-timeline]").exists()).toBe(false);
  });
});
