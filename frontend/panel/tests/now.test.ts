import { afterEach, describe, expect, it, vi } from "vitest";
import { effectScope } from "vue";
import { TICK, useNow } from "../src/composables/now";

afterEach(() => {
  vi.useRealTimers();
});

describe("the clock", () => {
  it("ticks while anything uses it, and stops once nothing does", () => {
    vi.useFakeTimers({ now: new Date("2026-11-29T10:00:00Z") });
    const first = effectScope();
    const second = effectScope();

    const now = first.run(() => useNow())!;
    second.run(() => useNow());
    expect(now.value.toISOString()).toBe("2026-11-29T10:00:00.000Z");
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(TICK);
    expect(now.value.toISOString()).toBe("2026-11-29T10:00:30.000Z");

    // One user left: it keeps ticking, for that one.
    first.stop();
    expect(vi.getTimerCount()).toBe(1);

    second.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("starts from the time it is, not from when it last ticked", () => {
    vi.useFakeTimers({ now: new Date("2026-11-29T10:00:00Z") });
    const earlier = effectScope();
    earlier.run(() => useNow());
    earlier.stop();

    // Nothing used it for two hours.
    vi.setSystemTime(new Date("2026-11-29T12:00:00Z"));
    const later = effectScope();
    const now = later.run(() => useNow())!;

    expect(now.value.toISOString()).toBe("2026-11-29T12:00:00.000Z");
    later.stop();
  });
});
