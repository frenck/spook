import { afterEach, describe, expect, it, vi } from "vitest";
import { LINGER, watchSpookLabel } from "../src/elements/batteries/label";
import { LABEL, batteriesHass } from "./batteries-hass";
import { settle } from "./repairs-hass";

afterEach(() => {
  vi.useRealTimers();
});

describe("which label is Spook's", () => {
  it("is asked once per page, however many cards ask", async () => {
    const { hass } = batteriesHass();
    const first = vi.fn();
    const second = vi.fn();

    const stopFirst = watchSpookLabel(hass, first);
    const stopSecond = watchSpookLabel(hass, second);
    await settle();

    expect(hass.callWS).toHaveBeenCalledOnce();
    expect(first).toHaveBeenLastCalledWith(LABEL, "known");
    expect(second).toHaveBeenLastCalledWith(LABEL, "known");
    stopFirst();
    stopSecond();
  });

  it("is asked again after a reconnect", async () => {
    const { hass } = batteriesHass();
    const stop = watchSpookLabel(hass, vi.fn());
    await settle();

    const [[, reconnected]] = vi.mocked(hass.connection.addEventListener).mock
      .calls;
    reconnected();
    await settle();

    expect(hass.callWS).toHaveBeenCalledTimes(2);
    stop();
  });

  it("stops following a moment after the last card went", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { hass } = batteriesHass();
    const stop = watchSpookLabel(hass, vi.fn());
    await vi.advanceTimersByTimeAsync(0);

    stop();
    await vi.advanceTimersByTimeAsync(LINGER);

    expect(hass.connection.removeEventListener).toHaveBeenCalledOnce();
  });
});
