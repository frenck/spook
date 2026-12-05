import { describe, expect, it, vi } from "vitest";
import {
  ERR_NOT_RUNNING,
  inspectSpookRules,
} from "../src/websocket/rules-inspect";
import { fetchSpookRules, type SpookRule } from "../src/websocket/rules-list";
import {
  isRulesNotLoaded,
  subscribeSpookRules,
  type SpookRulesEvent,
} from "../src/websocket/rules-subscribe";
import { updateSpookRules } from "../src/websocket/rules-update";
import { fakeHass } from "./fake-hass";

const emptyAreas: SpookRule = {
  rule_id: "empty_areas",
  domain: "homeassistant",
  enabled: true,
  open_issues: 2,
  ignored_issues: 1,
  documentation_url: "https://spook.boo/homeassistant#empty-areas",
  excludable: true,
  excluded_by: ["area", "floor"],
  state: "set_up",
  looking: false,
  last_look: {
    finished: "2026-11-29T12:00:00+00:00",
    outcome: "could_not_look",
    detail: "The frontend has no icon list",
    left_out: 0,
  },
};

describe("fetchSpookRules", () => {
  it("asks spook/rules/list", async () => {
    const hass = fakeHass({
      callWS: vi.fn().mockResolvedValue({ rules: [emptyAreas] }),
    });

    await expect(fetchSpookRules(hass)).resolves.toEqual({
      rules: [emptyAreas],
    });
    expect(hass.callWS).toHaveBeenCalledExactlyOnceWith({
      type: "spook/rules/list",
    });
  });
});

describe("updateSpookRules", () => {
  it("asks spook/rules/update with the switches", async () => {
    const switchedOff = { ...emptyAreas, enabled: false };
    const hass = fakeHass({
      callWS: vi.fn().mockResolvedValue({ rules: [switchedOff] }),
    });

    await expect(
      updateSpookRules(hass, { empty_areas: false }),
    ).resolves.toEqual({ rules: [switchedOff] });
    expect(hass.callWS).toHaveBeenCalledExactlyOnceWith({
      type: "spook/rules/update",
      rules: { empty_areas: false },
    });
  });
});

describe("inspectSpookRules", () => {
  it("asks spook/rules/inspect for the rules given", async () => {
    const hass = fakeHass({
      callWS: vi.fn().mockResolvedValue({ rules: ["empty_areas"] }),
    });

    await expect(inspectSpookRules(hass, ["empty_areas"])).resolves.toEqual({
      rules: ["empty_areas"],
    });
    expect(hass.callWS).toHaveBeenCalledExactlyOnceWith({
      type: "spook/rules/inspect",
      rules: ["empty_areas"],
    });
  });

  it("asks for every rule that runs, without rules", async () => {
    const hass = fakeHass({
      callWS: vi.fn().mockResolvedValue({ rules: ["empty_areas"] }),
    });

    await inspectSpookRules(hass);

    expect(hass.callWS).toHaveBeenCalledExactlyOnceWith({
      type: "spook/rules/inspect",
    });
  });

  it("names the error of a rule that does not run", () => {
    expect(ERR_NOT_RUNNING).toBe("not_running");
  });
});

describe("subscribeSpookRules", () => {
  it("subscribes to spook/rules/subscribe, and hands over its events", async () => {
    const unsubscribe = vi.fn(async () => {});
    let send: ((event: SpookRulesEvent) => void) | undefined;
    const hass = fakeHass();
    hass.connection.subscribeMessage = vi.fn(async (callback) => {
      send = callback as (event: SpookRulesEvent) => void;
      return unsubscribe;
    });
    const events: SpookRulesEvent[] = [];

    await expect(
      subscribeSpookRules(hass, (event) => events.push(event)),
    ).resolves.toBe(unsubscribe);
    send?.({ rules: [emptyAreas] });
    send?.({ not_loaded: true });

    expect(hass.connection.subscribeMessage).toHaveBeenCalledExactlyOnceWith(
      expect.any(Function),
      { type: "spook/rules/subscribe" },
    );
    expect(events).toEqual([{ rules: [emptyAreas] }, { not_loaded: true }]);
  });
});

describe("isRulesNotLoaded", () => {
  it("tells the event of an unloaded Spook from one with rules", () => {
    expect(isRulesNotLoaded({ not_loaded: true })).toBe(true);
    expect(isRulesNotLoaded({ rules: [] })).toBe(false);
  });
});
