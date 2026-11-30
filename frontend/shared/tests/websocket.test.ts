import { describe, expect, it, vi } from "vitest";
import { callSpookCommand, isNotLoaded } from "../src/websocket/command";
import {
  isHappinessNotLoaded,
  subscribeSpookHappiness,
} from "../src/websocket/happiness-subscribe";
import {
  isHeldAutomationsNotLoaded,
  subscribeHeldAutomations,
} from "../src/websocket/held-automations-subscribe";
import { fetchSpookInfo } from "../src/websocket/info";
import { fakeHass } from "./fake-hass";

describe("callSpookCommand", () => {
  it("sends the command with its fields", async () => {
    const hass = fakeHass({
      callWS: vi.fn().mockResolvedValue({ done: true }),
    });

    await expect(
      callSpookCommand(hass, "spook/example/get", { name: "ghost" }),
    ).resolves.toEqual({ done: true });
    expect(hass.callWS).toHaveBeenCalledExactlyOnceWith({
      type: "spook/example/get",
      name: "ghost",
    });
  });

  it("keeps the type when a field has the same name", async () => {
    const hass = fakeHass({ callWS: vi.fn().mockResolvedValue(null) });

    await callSpookCommand(hass, "spook/example/get", { type: "something" });

    expect(hass.callWS).toHaveBeenCalledExactlyOnceWith({
      type: "spook/example/get",
    });
  });
});

describe("isNotLoaded", () => {
  it("tells a Spook that is not loaded from a command that failed", () => {
    expect(isNotLoaded({ code: "not_loaded", message: "Not now" })).toBe(true);
    expect(isNotLoaded({ code: "unauthorized", message: "No" })).toBe(false);
    expect(isNotLoaded(new Error("not_loaded"))).toBe(false);
    expect(isNotLoaded(undefined)).toBe(false);
  });
});

describe("fetchSpookInfo", () => {
  it("asks spook/info", async () => {
    const hass = fakeHass({
      callWS: vi.fn().mockResolvedValue({ version: "4.2.0" }),
    });

    await expect(fetchSpookInfo(hass)).resolves.toEqual({ version: "4.2.0" });
    expect(hass.callWS).toHaveBeenCalledExactlyOnceWith({ type: "spook/info" });
  });
});

describe("subscribeHeldAutomations", () => {
  it("subscribes, and leaves subscribing again after a reconnect to the caller", async () => {
    const hass = fakeHass();
    const callback = vi.fn();

    await subscribeHeldAutomations(hass, callback);

    expect(hass.connection.subscribeMessage).toHaveBeenCalledExactlyOnceWith(
      callback,
      { type: "spook/held_automations/subscribe" },
      { resubscribe: false },
    );
  });

  it("tells the last event of an unloaded Spook from a list", () => {
    expect(isHeldAutomationsNotLoaded({ not_loaded: true })).toBe(true);
    expect(isHeldAutomationsNotLoaded({ held: {} })).toBe(false);
  });
});

describe("subscribeSpookHappiness", () => {
  it("subscribes, and leaves subscribing again after a reconnect to the caller", async () => {
    const hass = fakeHass();
    const callback = vi.fn();

    await subscribeSpookHappiness(hass, callback);

    expect(hass.connection.subscribeMessage).toHaveBeenCalledExactlyOnceWith(
      callback,
      { type: "spook/happiness/subscribe" },
      { resubscribe: false },
    );
  });

  it("tells the last event of an unloaded Spook from no word yet", () => {
    expect(isHappinessNotLoaded({ not_loaded: true })).toBe(true);
    expect(isHappinessNotLoaded({ happiness: null })).toBe(false);
  });
});
