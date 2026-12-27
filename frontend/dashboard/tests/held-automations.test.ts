import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import type { SpookHeldAutomationsEvent } from "@spook/shared/websocket/held-automations-subscribe";
import { fakeHass } from "../../shared/tests/fake-hass";
import {
  LINGER,
  RETRY_AFTER,
  watchHeldAutomations,
} from "../src/elements/automation-actions/held-automations";

const SNOOZED = {
  "automation.porch_lights": {
    state: "off" as const,
    until: "2026-11-28T13:30:00+00:00",
  },
};

/**
 * A connection that remembers every subscription made on it, so a test can
 * send events down one and see whether it was ended.
 */
const fakeConnection = () => {
  const subscriptions: {
    callback: (event: SpookHeldAutomationsEvent) => void;
    message: Record<string, unknown>;
    options?: Record<string, unknown>;
    unsubscribe: ReturnType<typeof vi.fn>;
  }[] = [];
  const listeners: Record<string, Set<() => void>> = {};
  let refuseWith: unknown;

  const connection: HomeAssistant["connection"] = {
    sendMessagePromise: vi.fn(),
    subscribeEvents: vi.fn(),
    subscribeMessage: vi.fn(async (callback, message, options) => {
      if (refuseWith !== undefined) {
        const error = refuseWith;
        refuseWith = undefined;
        throw error;
      }
      const unsubscribe = vi.fn(async () => {});
      subscriptions.push({
        callback: callback as (event: SpookHeldAutomationsEvent) => void,
        message,
        options,
        unsubscribe,
      });
      return unsubscribe;
    }) as HomeAssistant["connection"]["subscribeMessage"],
    addEventListener: vi.fn((type: string, callback: () => void) => {
      (listeners[type] ??= new Set()).add(callback);
    }),
    removeEventListener: vi.fn((type: string, callback: () => void) => {
      listeners[type]?.delete(callback);
    }),
  };

  return {
    hass: fakeHass({ connection }),
    subscriptions,
    /** The newest subscription. */
    latest: () => subscriptions[subscriptions.length - 1],
    /** Makes the next subscription fail with this error. */
    refuseNext: (error: unknown) => {
      refuseWith = error;
    },
    fire: (type: string) => {
      for (const callback of listeners[type] ?? []) {
        callback();
      }
    },
    listening: (type: string) => listeners[type]?.size ?? 0,
  };
};

// The subscription settles a promise or two before it is there.
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("one subscription per page", () => {
  it("asks once, however many tiles want to know", async () => {
    const page = fakeConnection();

    watchHeldAutomations(page.hass, vi.fn());
    watchHeldAutomations(page.hass, vi.fn());
    watchHeldAutomations(page.hass, vi.fn());
    await settle();

    expect(page.subscriptions).toHaveLength(1);
    expect(page.latest().message).toEqual({
      type: "spook/held_automations/subscribe",
    });
    // It subscribes again by itself, see "after a reconnect" below.
    expect(page.latest().options).toEqual({ resubscribe: false });
  });

  it("tells every tile, and a late one what is known already", async () => {
    const page = fakeConnection();
    const first = vi.fn();
    const second = vi.fn();

    watchHeldAutomations(page.hass, first);
    watchHeldAutomations(page.hass, second);
    await settle();
    page.latest().callback({ held: SNOOZED });

    expect(first).toHaveBeenLastCalledWith(SNOOZED, "known");
    expect(second).toHaveBeenLastCalledWith(SNOOZED, "known");

    const late = vi.fn();
    watchHeldAutomations(page.hass, late);
    expect(late).toHaveBeenCalledExactlyOnceWith(SNOOZED, "known");
  });

  it("starts empty, before Home Assistant answered", () => {
    const page = fakeConnection();
    const listener = vi.fn();

    watchHeldAutomations(page.hass, listener);

    expect(listener).toHaveBeenCalledExactlyOnceWith({}, "waiting");
  });

  it("knows nothing is held once Spook says so", async () => {
    const page = fakeConnection();
    const listener = vi.fn();
    watchHeldAutomations(page.hass, listener);
    await settle();

    page.latest().callback({ held: {} });

    expect(listener).toHaveBeenLastCalledWith({}, "known");
  });

  it("ends a while after the last tile went", async () => {
    const page = fakeConnection();
    const stopFirst = watchHeldAutomations(page.hass, vi.fn());
    const stopSecond = watchHeldAutomations(page.hass, vi.fn());
    await settle();

    stopFirst();
    await vi.advanceTimersByTimeAsync(LINGER);
    expect(page.latest().unsubscribe).not.toHaveBeenCalled();

    stopSecond();
    await vi.advanceTimersByTimeAsync(LINGER);
    expect(page.latest().unsubscribe).toHaveBeenCalledOnce();
    expect(page.listening("ready")).toBe(0);
  });

  it("keeps going for tiles that come right back, like on a new view", async () => {
    const page = fakeConnection();
    const stop = watchHeldAutomations(page.hass, vi.fn());
    await settle();

    stop();
    await vi.advanceTimersByTimeAsync(LINGER / 2);
    watchHeldAutomations(page.hass, vi.fn());
    await vi.advanceTimersByTimeAsync(LINGER);

    expect(page.subscriptions).toHaveLength(1);
    expect(page.latest().unsubscribe).not.toHaveBeenCalled();
  });

  it("is one per connection, so another Home Assistant gets its own", async () => {
    const one = fakeConnection();
    const other = fakeConnection();

    watchHeldAutomations(one.hass, vi.fn());
    watchHeldAutomations(other.hass, vi.fn());
    await settle();

    expect(one.subscriptions).toHaveLength(1);
    expect(other.subscriptions).toHaveLength(1);
  });
});

describe("when Spook is not there", () => {
  it("forgets what was held once Spook unloads, and asks again later", async () => {
    const page = fakeConnection();
    const listener = vi.fn();
    watchHeldAutomations(page.hass, listener);
    await settle();
    page.latest().callback({ held: SNOOZED });

    page.latest().callback({ not_loaded: true });

    // Nobody puts the automation back while Spook is gone.
    expect(listener).toHaveBeenLastCalledWith({}, "waiting");
    expect(page.subscriptions).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    expect(page.subscriptions).toHaveLength(2);

    page.latest().callback({ held: SNOOZED });
    expect(listener).toHaveBeenLastCalledWith(SNOOZED, "known");
  });

  it.each([
    ["not loaded", "not_loaded"],
    ["not set up yet, after a restart", "unknown_command"],
  ])("asks again later when Spook is %s", async (_name, code) => {
    const page = fakeConnection();
    page.refuseNext({ code, message: "Not now" });

    watchHeldAutomations(page.hass, vi.fn());
    await settle();
    expect(page.subscriptions).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    expect(page.subscriptions).toHaveLength(1);
  });

  it("gives up on any other refusal, and says so", async () => {
    const page = fakeConnection();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const listener = vi.fn();
    page.refuseNext({ code: "unauthorized", message: "No" });

    watchHeldAutomations(page.hass, listener);
    await settle();
    await vi.advanceTimersByTimeAsync(RETRY_AFTER * 3);

    expect(page.subscriptions).toHaveLength(0);
    // Not "nothing held": a card can tell the difference, and say so.
    expect(listener).toHaveBeenLastCalledWith({}, "refused");
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });

  it("stops asking once no tile wants to know", async () => {
    const page = fakeConnection();
    page.refuseNext({ code: "not_loaded", message: "Not now" });

    const stop = watchHeldAutomations(page.hass, vi.fn());
    await settle();
    stop();
    await vi.advanceTimersByTimeAsync(LINGER + RETRY_AFTER);

    expect(page.subscriptions).toHaveLength(0);
  });
});

describe("after a reconnect", () => {
  it.each([
    ["not loaded yet", "not_loaded"],
    ["not set up yet", "unknown_command"],
  ])("forgets what it heard before when Spook is %s", async (_name, code) => {
    const page = fakeConnection();
    const listener = vi.fn();
    watchHeldAutomations(page.hass, listener);
    await settle();
    page.latest().callback({ held: SNOOZED });
    expect(listener).toHaveBeenLastCalledWith(SNOOZED, "known");

    page.refuseNext({ code, message: "Not now" });
    page.fire("ready");
    await settle();

    // Nobody keeps that snooze up to date any more, so no tile shows it.
    expect(listener).toHaveBeenLastCalledWith({}, "waiting");

    // Not even one that comes later.
    const late = vi.fn();
    watchHeldAutomations(page.hass, late);
    expect(late).toHaveBeenCalledExactlyOnceWith({}, "waiting");
  });

  it("subscribes again, and hears the whole list again", async () => {
    const page = fakeConnection();
    const listener = vi.fn();
    watchHeldAutomations(page.hass, listener);
    await settle();
    const before = page.latest();

    page.fire("ready");
    await settle();

    expect(page.subscriptions).toHaveLength(2);
    // What the old connection still sends, if anything, no longer counts.
    before.callback({ held: SNOOZED });
    expect(listener).toHaveBeenLastCalledWith({}, "waiting");

    page.latest().callback({ held: SNOOZED });
    expect(listener).toHaveBeenLastCalledWith(SNOOZED, "known");
  });
});
