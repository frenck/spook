import { afterEach, describe, expect, it, vi } from "vitest";
import { GhostMotion, PLAY_FOR } from "../src/elements/happiness/motion";

/** An animation the way `getAnimations()` hands out a CSS one. */
const animation = (duration: number) => {
  const timing: { duration: number; iterations?: number } = { duration };
  return {
    timing,
    currentTime: 1234 as number | null,
    playState: "running" as string,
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
    hasUpdated: false,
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
    bounce.playState = "finished";
    motion.replay();

    expect(bounce.currentTime).toBe(0);
    expect(bounce.play).toHaveBeenCalledTimes(2);
  });

  it("leaves a part that is still moving alone on replay, so it does not snap", () => {
    const bounce = animation(1000);
    const motion = new GhostMotion(host([bounce]));

    motion.hostUpdated();
    bounce.currentTime = 500;
    motion.replay();

    expect(bounce.currentTime).toBe(500);
    expect(bounce.play).toHaveBeenCalledTimes(1);
  });

  it("plays only for a new drawing, not for every update", () => {
    const bounce = animation(1000);
    const motion = new GhostMotion(host([bounce]));

    motion.hostUpdated();
    motion.hostUpdated();

    expect(bounce.play).toHaveBeenCalledTimes(1);
  });

  it("picks up the new animations when the element is back on the page", () => {
    const first = animation(1000);
    const animations = [first];
    const element = host(animations);
    const motion = new GhostMotion(element);

    motion.hostConnected();
    motion.hostUpdated();
    element.hasUpdated = true;
    motion.hostDisconnected();

    // The browser made them again for the same drawing.
    const again = animation(1000);
    animations.splice(0, 1, again);
    motion.hostConnected();
    expect(element.requestUpdate).toHaveBeenCalled();

    motion.hostUpdated();
    expect(again.timing.iterations).toBe(PLAY_FOR / 1000);
    expect(again.play).toHaveBeenCalledTimes(1);
  });
});

describe("hidden", () => {
  it("picks up the animations once the element is shown again", () => {
    const animations: ReturnType<typeof animation>[] = [];
    const element = host(animations);
    const motion = new GhostMotion(element);

    element.hidden = true;
    motion.hostUpdated();

    const bounce = animation(1000);
    animations.push(bounce);
    element.hidden = false;
    motion.hostUpdated();

    expect(bounce.timing.iterations).toBe(PLAY_FOR / 1000);
    expect(bounce.play).toHaveBeenCalledTimes(1);
  });
});

describe("under something hidden", () => {
  it("picks up the new animations once it comes on screen", () => {
    let seen: ((entries: { isIntersecting: boolean }[]) => void) | undefined;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: typeof seen) {
          seen = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    const animations: ReturnType<typeof animation>[] = [];
    const motion = new GhostMotion(host(animations));
    motion.hostConnected();
    motion.hostUpdated();

    // Shown: the browser made them for the drawing that was there.
    const bounce = animation(1000);
    animations.push(bounce);
    seen!([{ isIntersecting: true }]);

    expect(bounce.timing.iterations).toBe(PLAY_FOR / 1000);
    expect(bounce.play).toHaveBeenCalledTimes(1);

    // Seen again later: nothing new, nothing played again.
    seen!([{ isIntersecting: true }]);
    expect(bounce.play).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("lets go of what the browser cancelled, and keeps what finished", () => {
    let seen: ((entries: { isIntersecting: boolean }[]) => void) | undefined;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: typeof seen) {
          seen = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    const bounce = animation(1000);
    const blink = animation(1000);
    const animations = [bounce, blink];
    const motion = new GhostMotion(host(animations));
    motion.hostConnected();
    motion.hostUpdated();

    // Hidden and shown: the bounce was cancelled and made anew, the blink
    // had already come to rest.
    bounce.playState = "idle";
    blink.playState = "finished";
    const again = animation(1000);
    animations.splice(0, 2, again);
    seen!([{ isIntersecting: true }]);
    motion.replay();

    expect(blink.play).toHaveBeenCalledTimes(2);
    expect(again.play).toHaveBeenCalledTimes(1);

    // Nothing to see from outside: what grows is what is held.
    const held = (motion as unknown as { _animations: unknown[] })._animations;
    expect(held).toEqual([blink, again]);
    vi.unstubAllGlobals();
  });
});

describe("with reduced motion", () => {
  const preference = (reduce: boolean) => {
    let changed: (() => void) | undefined;
    const query = {
      matches: reduce,
      addEventListener: (_: string, listener: () => void) => {
        changed = listener;
      },
      removeEventListener: vi.fn(),
    };
    vi.stubGlobal("matchMedia", () => query);
    return {
      query,
      change: (to: boolean) => {
        query.matches = to;
        changed?.();
      },
    };
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("plays nothing on hover once it is switched on", () => {
    const { change } = preference(false);
    const bounce = animation(1000);
    const element = host([bounce]);
    const motion = new GhostMotion(element);
    motion.hostConnected();
    motion.hostUpdated();

    change(true);
    motion.replay();

    expect(bounce.play).toHaveBeenCalledTimes(1);
    expect(element.requestUpdate).toHaveBeenCalled();
  });

  it("cuts the new animations short once it is switched off", () => {
    const { change } = preference(true);
    const animations: ReturnType<typeof animation>[] = [];
    const motion = new GhostMotion(host(animations));
    motion.hostConnected();
    motion.hostUpdated();

    const bounce = animation(1000);
    animations.push(bounce);
    change(false);
    motion.hostUpdated();

    expect(bounce.timing.iterations).toBe(PLAY_FOR / 1000);
    expect(bounce.play).toHaveBeenCalledTimes(1);
  });
});
