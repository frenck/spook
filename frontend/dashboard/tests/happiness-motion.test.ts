import { describe, expect, it, vi } from "vitest";
import { GhostMotion, PLAY_FOR } from "../src/elements/happiness/motion";

/** An animation the way `getAnimations()` hands out a CSS one. */
const animation = (duration: number) => {
  const timing: { duration: number; iterations?: number } = { duration };
  return {
    timing,
    currentTime: 1234 as number | null,
    playState: "running",
    effect: {
      getTiming: () => timing,
      updateTiming: (change: { iterations: number }) =>
        Object.assign(timing, change),
    },
    play: vi.fn(),
    pause: vi.fn(),
    cancel: vi.fn(),
  };
};

const host = (animations: ReturnType<typeof animation>[]) => {
  const root = document.createElement("div");
  root.innerHTML = '<span class="ghost"><svg></svg></span>';
  const svg = root.querySelector("svg")!;
  Object.assign(svg, { getAnimations: () => animations });

  const element = document.createElement("div");
  return Object.assign(element, {
    renderRoot: root,
    addController: vi.fn(),
    removeController: vi.fn(),
    requestUpdate: vi.fn(),
    updateComplete: Promise.resolve(true),
  });
};

describe("how long he moves", () => {
  it("cuts every animation to whole rounds of its own, about as long as asked", () => {
    const bounce = animation(1000);
    const blink = animation(4000);
    const glance = animation(3000);
    const motion = new GhostMotion(host([bounce, blink, glance]));

    motion.hostUpdated();

    expect(bounce.timing.iterations).toBe(PLAY_FOR / 1000);
    expect(blink.timing.iterations).toBe(2);
    expect(glance.timing.iterations).toBe(2);
  });

  it("plays from the start when he turns up, and again on replay", () => {
    const bounce = animation(1000);
    const motion = new GhostMotion(host([bounce]));

    motion.hostUpdated();
    expect(bounce.currentTime).toBe(0);
    expect(bounce.play).toHaveBeenCalledTimes(1);

    bounce.currentTime = 5000;
    motion.replay();

    expect(bounce.currentTime).toBe(0);
    expect(bounce.play).toHaveBeenCalledTimes(2);
  });

  it("plays only for a new drawing, not for every update", () => {
    const bounce = animation(1000);
    const motion = new GhostMotion(host([bounce]));

    motion.hostUpdated();
    motion.hostUpdated();

    expect(bounce.play).toHaveBeenCalledTimes(1);
  });

  it("stops what is left when the element leaves the page", () => {
    const bounce = animation(1000);
    const motion = new GhostMotion(host([bounce]));

    motion.hostUpdated();
    motion.hostDisconnected();

    expect(bounce.cancel).toHaveBeenCalled();
  });
});
