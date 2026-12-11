/** Panning and zooming X-ray's picture: it moves when asked, and only then. */
import { describe, expect, it, vi } from "vitest";
import { effectScope, nextTick, ref, shallowRef } from "vue";
import {
  FIT_MARGIN,
  fitCards,
  endsAbove,
  fitView,
  fitWidth,
  LINE_HEIGHT,
  MAX_SCALE,
  MIN_SCALE,
  PAN_STEP,
  revealSpot,
  STEP,
  usePanZoom,
  zoomView,
} from "../src/composables/pan-zoom";

describe("fitting the picture", () => {
  it("shows all of it, in the middle", () => {
    const view = fitView(
      { width: 2000, height: 1000 },
      { width: 1048, height: 1048 },
    );

    expect(view.scale).toBe(0.5);
    expect(view.x).toBe(24);
    expect(view.y).toBe((1048 - 500) / 2);
  });

  it("starts a short picture where a tall one starts, given a top", () => {
    const short = fitView(
      { width: 400, height: 200 },
      { width: 1000, height: 1000 },
      104,
    );
    const tall = fitView(
      { width: 400, height: 2000 },
      { width: 1000, height: 1000 },
      104,
    );

    expect(short.y).toBe(104);
    expect(tall.y).toBe(104);
    // The tall one shrinks to fit what is left under the top.
    expect(tall.scale).toBe((1000 - 104 - 24) / 2000);
  });

  it("says whether a picture ends above what floats over the bottom", () => {
    const box = { width: 1000, height: 800 };
    const picture = { width: 400, height: 500 };
    const view = { scale: 1, x: 0, y: 120 };

    // It ends at 620: clear of a frame 180 high, not of one 181 high.
    expect(endsAbove(view, picture, box, 180)).toBe(true);
    expect(endsAbove(view, picture, box, 181)).toBe(false);
  });

  it("never blows a small home up", () => {
    expect(
      fitView({ width: 200, height: 100 }, { width: 1000, height: 1000 }).scale,
    ).toBe(1);
  });

  it("never goes below the smallest zoom", () => {
    expect(
      fitView({ width: 100_000, height: 100 }, { width: 500, height: 500 })
        .scale,
    ).toBe(MIN_SCALE);
  });
});

describe("fitting a floor to the width", () => {
  const fit = fitWidth({ top: 100, smallest: 1, largest: 1 });

  it("starts at the start of a picture wider than the box", () => {
    const view = fit(
      { width: 2000, height: 500 },
      { width: 1000, height: 800 },
    );

    expect(view.x).toBe(24);
    expect(view.y).toBe(100);
  });

  it("opens on the end where what it keeps in view is, when it does not fit", () => {
    const view = fit(
      { width: 2000, height: 500 },
      { width: 1000, height: 800 },
      { x: 1900, y: 200 },
    );

    // The right end of the picture at the right of the box.
    expect(view.x).toBe(1000 - 24 - 2000);
  });

  it("keeps what it keeps in view in view, also near the middle", () => {
    const view = fit(
      { width: 3000, height: 500 },
      { width: 1000, height: 800 },
      { x: 1600, y: 200 },
    );
    const at = view.x + 1600 * view.scale;

    expect(at).toBeGreaterThanOrEqual(24);
    expect(at).toBeLessThanOrEqual(1000 - 24);
  });

  it("never moves past the ends of the picture to keep a spot in view", () => {
    const view = fit(
      { width: 1100, height: 500 },
      { width: 1000, height: 800 },
      { x: 1080, y: 200 },
    );

    // The end of the picture at the end of the box, not past it.
    expect(view.x).toBe(1000 - 24 - 1100);
  });

  it("keeps a picture that fits in the middle, wherever that is", () => {
    const view = fit(
      { width: 500, height: 500 },
      { width: 1000, height: 800 },
      { x: 450, y: 200 },
    );

    expect(view.x).toBe(250);
  });

  it("stays at the top while what it keeps in view is in view", () => {
    const view = fit(
      { width: 500, height: 900 },
      { width: 1000, height: 800 },
      { x: 250, y: 500 },
    );

    expect(view.y).toBe(100);
  });

  it("never moves under what floats on top, not even to show a spot further down", () => {
    // What floats over the picture wins: nothing of the picture's own text
    // lies under it at rest. The spot is a pan away.
    const view = fit(
      { width: 2000, height: 1200 },
      { width: 1000, height: 500 },
      { x: 100, y: 858 },
    );

    expect(view.y).toBe(100);
  });
});

describe("fitting a room and the cards its lines end in", () => {
  const fit = fitCards({ top: 100, smallest: 12 / 13, largest: 1.15 });
  /** Three cards of 300, 14 apart: 928 wide. */
  const cards = [0, 314, 628].map((x) => ({ x, width: 300 }));
  const picture = { width: 928, height: 400 };

  it("shows every card when the names stay 12 px or more", () => {
    const view = fit(picture, { width: 1000, height: 800 }, cards);
    expect(view.x).toBeGreaterThanOrEqual(FIT_MARGIN);
    expect(view.x + picture.width * view.scale).toBeLessThanOrEqual(
      1000 - FIT_MARGIN + 0.001,
    );
    expect(view.y).toBe(100);
  });

  it("puts a room with room to spare in the middle", () => {
    const view = fit(picture, { width: 1200, height: 800 }, cards);
    expect(view.scale).toBe(1.15);
    expect(view.x).toBeCloseTo((1200 - picture.width * 1.15) / 2);
  });

  it("never ends the view on a card that another card crosses", () => {
    // A node under the rooms ends halfway the second room: that is no
    // place to stop, or a third of a room shows.
    const rooms = [
      { x: 0, width: 380 },
      { x: 394, width: 156 },
      { x: 564, width: 156 },
    ];
    const node = { x: 0, width: 470 };
    const view = fit({ width: 720, height: 400 }, { width: 510, height: 800 }, [
      ...rooms,
      node,
    ]);
    const inView = (510 - 2 * FIT_MARGIN) / view.scale;
    expect(inView).toBeGreaterThanOrEqual(380);
    // At most an edge of the second room.
    expect(inView).toBeLessThan(394 + 156 / 4);
  });

  it("opens on the room and the whole cards nearest it, never half a card", () => {
    // 700 wide: all three at 12 px would need 1054.
    const view = fit(picture, { width: 700, height: 800 }, cards);
    expect(view.scale).toBeGreaterThanOrEqual(12 / 13);
    expect(view.x).toBe(FIT_MARGIN);
    const inView = (700 - 2 * FIT_MARGIN) / view.scale;
    // The second card ends in view, and the third starts out of it.
    expect(inView).toBeGreaterThanOrEqual(614);
    expect(inView).toBeLessThanOrEqual(628);
  });

  it("opens on the room alone when nothing else fits whole", () => {
    const view = fit(picture, { width: 300, height: 800 }, cards);
    expect(view.x).toBe(FIT_MARGIN);
    expect(view.scale).toBe(12 / 13);
  });
});

describe("zooming", () => {
  it("keeps the point it zooms around where it is", () => {
    const before = { scale: 1, x: 10, y: 20 };
    const at = { x: 300, y: 200 };

    const after = zoomView(before, 2, at);

    // The picture's point under `at` stays under `at`.
    const pointBefore = {
      x: (at.x - before.x) / before.scale,
      y: (at.y - before.y) / before.scale,
    };
    expect(after.x + pointBefore.x * after.scale).toBeCloseTo(at.x);
    expect(after.y + pointBefore.y * after.scale).toBeCloseTo(at.y);
  });

  it("stays within its limits", () => {
    const view = { scale: 1, x: 0, y: 0 };

    expect(zoomView(view, 100, { x: 0, y: 0 }).scale).toBe(MAX_SCALE);
    expect(zoomView(view, 0.001, { x: 0, y: 0 }).scale).toBe(MIN_SCALE);
  });
});

/** The composable on a box of this size, with a picture of that size. */
const panZoom = async (options: Parameters<typeof usePanZoom>[2] = {}) => {
  const box = document.createElement("div");
  Object.defineProperty(box, "clientWidth", { value: 1048 });
  Object.defineProperty(box, "clientHeight", { value: 548 });
  const boxRef = shallowRef<HTMLElement>(box);
  const picture = ref({ width: 2000, height: 1000 });

  const scope = effectScope();
  const panZoom = scope.run(() => usePanZoom(boxRef, picture, options))!;
  await nextTick();
  return { ...panZoom, box, picture, stop: () => scope.stop() };
};

const key = (name: string) => new KeyboardEvent("keydown", { key: name });

describe("the picture in its box", () => {
  it("fits the first time it shows", async () => {
    const { view, stop } = await panZoom();

    expect(view.value.scale).toBe(0.5);
    stop();
  });

  it("zooms and fits with the keyboard", async () => {
    const { view, handlers, stop } = await panZoom();

    handlers.keydown(key("+"));
    expect(view.value.scale).toBeCloseTo(0.5 * STEP);

    handlers.keydown(key("-"));
    expect(view.value.scale).toBeCloseTo(0.5);

    handlers.keydown(key("ArrowRight"));
    handlers.keydown(key("0"));
    expect(view.value).toEqual(
      fitView({ width: 2000, height: 1000 }, { width: 1048, height: 548 }),
    );
    stop();
  });

  it("pans with the arrows", async () => {
    const { view, handlers, stop } = await panZoom();
    const before = { ...view.value };

    handlers.keydown(key("ArrowLeft"));
    handlers.keydown(key("ArrowUp"));

    expect(view.value.x).toBe(before.x + PAN_STEP);
    expect(view.value.y).toBe(before.y + PAN_STEP);
    stop();
  });

  it("leaves keys with a modifier to the browser", async () => {
    const { view, handlers, stop } = await panZoom();
    const before = { ...view.value };

    handlers.keydown(new KeyboardEvent("keydown", { key: "+", ctrlKey: true }));

    expect(view.value).toEqual(before);
    stop();
  });

  it("stays where it was put when the home changes", async () => {
    const { view, handlers, picture, stop } = await panZoom();
    handlers.keydown(key("+"));
    const moved = { ...view.value };

    picture.value = { width: 2400, height: 1200 };
    await nextTick();

    expect(view.value).toEqual(moved);
    stop();
  });

  it("fits again when the home changes, while nobody moved it", async () => {
    const { view, picture, stop } = await panZoom();

    picture.value = { width: 4000, height: 1000 };
    await nextTick();

    expect(view.value.scale).toBe(0.25);
    stop();
  });

  it("keeps the picture under the fingers while pinching", async () => {
    const { handlers, view, stop } = await panZoom();
    const finger = (type: string, pointerId: number, x: number) =>
      new PointerEvent(type, {
        pointerId,
        clientX: x,
        clientY: 100,
        pointerType: "touch",
      });
    const underFinger = (x: number) => ({
      x: (x - view.value.x) / view.value.scale,
      y: (100 - view.value.y) / view.value.scale,
    });

    // One finger stays put, the other moves away from it.
    handlers.pointerdown(finger("pointerdown", 1, 0));
    handlers.pointerdown(finger("pointerdown", 2, 100));
    const held = underFinger(0);
    const scale = view.value.scale;
    handlers.pointermove(finger("pointermove", 2, 200));

    expect(view.value.scale).toBeCloseTo(scale * 2);
    expect(view.value.x + held.x * view.value.scale).toBeCloseTo(0);
    expect(view.value.y + held.y * view.value.scale).toBeCloseTo(100);
    stop();
  });

  it("goes nowhere on the select that ends a drag", async () => {
    const { handlers, onClickCapture, stop } = await panZoom();
    const pointer = (type: string, x: number) =>
      new PointerEvent(type, {
        pointerId: 1,
        clientX: x,
        clientY: 0,
        button: 0,
        pointerType: "mouse",
      });

    handlers.pointerdown(pointer("pointerdown", 0));
    handlers.pointermove(pointer("pointermove", 40));
    handlers.pointerup(pointer("pointerup", 40));
    const click = new MouseEvent("click", { cancelable: true });
    onClickCapture(click);

    expect(click.defaultPrevented).toBe(true);

    // A select without a drag goes where it goes.
    handlers.pointerdown(pointer("pointerdown", 0));
    handlers.pointerup(pointer("pointerup", 0));
    const select = new MouseEvent("click", { cancelable: true });
    onClickCapture(select);
    expect(select.defaultPrevented).toBe(false);
    stop();
  });
  it("lets the next select through when the browser took a drag over", async () => {
    const { handlers, onClickCapture, stop } = await panZoom();
    const pointer = (type: string, x: number) =>
      new PointerEvent(type, {
        pointerId: 1,
        clientX: x,
        clientY: 0,
        button: 0,
        pointerType: "mouse",
      });

    handlers.pointerdown(pointer("pointerdown", 0));
    handlers.pointermove(pointer("pointermove", 40));
    handlers.pointercancel(pointer("pointercancel", 40));
    // Like on zoom: its own press never reaches the picture.
    const zoom = new MouseEvent("click", { cancelable: true });
    onClickCapture(zoom);

    expect(zoom.defaultPrevented).toBe(false);
    stop();
  });

  it("keeps the browser from dragging a link away from a pan", async () => {
    const { handlers, stop } = await panZoom();
    const drag = new Event("dragstart", { cancelable: true }) as DragEvent;

    handlers.dragstart(drag);

    expect(drag.defaultPrevented).toBe(true);
    stop();
  });

  it("scrolls as far for a wheel that counts lines or pages", async () => {
    const { handlers, view, stop } = await panZoom();
    const wheel = (deltaMode: number, deltaY: number) =>
      new WheelEvent("wheel", { deltaMode, deltaY, cancelable: true });

    const start = view.value.y;
    handlers.wheel(wheel(WheelEvent.DOM_DELTA_LINE, 3));
    expect(view.value.y).toBe(start - 3 * LINE_HEIGHT);

    // A page is the height of the box.
    handlers.wheel(wheel(WheelEvent.DOM_DELTA_PAGE, 1));
    expect(view.value.y).toBe(start - 3 * LINE_HEIGHT - 548);

    handlers.wheel(wheel(WheelEvent.DOM_DELTA_PIXEL, 10));
    expect(view.value.y).toBe(start - 3 * LINE_HEIGHT - 548 - 10);
    stop();
  });
});

describe("the whole picture on request", () => {
  // A picture that rests at life size, wider than the box: whole, it halves.
  const rest = { scale: 1, x: 24, y: 0 };
  const whole = { scale: 0.5, x: 24, y: 0 };
  const options = { fit: () => rest, whole: () => whole };

  it("shows whole on Fit, and the next Fit takes it back", async () => {
    const { view, fit, showingWhole, fitShowsWhole, stop } =
      await panZoom(options);
    expect(view.value).toEqual(rest);
    expect(fitShowsWhole.value).toBe(true);

    fit();
    expect(view.value).toEqual(whole);
    expect(showingWhole.value).toBe(true);
    expect(fitShowsWhole.value).toBe(false);

    fit();
    expect(view.value).toEqual(rest);
    expect(showingWhole.value).toBe(false);
    stop();
  });

  it("keeps the room for the whole picture when it moves, and shows it whole again first", async () => {
    const { view, fit, handlers, showingWhole, fitShowsWhole, stop } =
      await panZoom(options);
    fit();
    handlers.keydown(key("ArrowUp"));

    expect(showingWhole.value).toBe(true);
    expect(fitShowsWhole.value).toBe(true);
    handlers.keydown(key("0"));
    expect(view.value).toEqual(whole);
    handlers.keydown(key("0"));
    expect(view.value).toEqual(rest);
    stop();
  });

  it("goes back to rest when the whole picture stops fitting while it shows", async () => {
    // A phone turned on its side: whole, it no longer fits.
    const possible = ref(true);
    const { view, fit, handlers, showingWhole, stop } = await panZoom({
      fit: () => rest,
      whole: () => (possible.value ? whole : undefined),
    });
    fit();
    handlers.keydown(key("ArrowUp"));

    possible.value = false;
    await nextTick();

    expect(showingWhole.value).toBe(false);
    expect(view.value).toEqual(rest);
    stop();
  });

  it("only fits a picture that shows whole at rest", async () => {
    const { view, fit, handlers, canShowWhole, stop } = await panZoom({
      fit: () => rest,
      whole: () => undefined,
    });
    expect(canShowWhole.value).toBe(false);

    handlers.keydown(key("ArrowUp"));
    fit();
    expect(view.value).toEqual(rest);
    stop();
  });
});

describe("focus in the picture", () => {
  const SVG = "http://www.w3.org/2000/svg";
  /**
   * Something in the picture, where it is on the screen, in a world drawn
   * at `drawn`: where the picture is on the screen right now, which is not
   * where it goes while it glides.
   */
  const inBox = (
    box: HTMLElement,
    rect: { left: number; top: number; width: number; height: number },
    drawn: { x: number; y: number; scale: number },
    keyboard = true,
    svg = false,
  ): HTMLElement | SVGElement => {
    const world = document.createElement("div");
    world.dataset.xrayWorld = "";
    box.append(world);
    world.getBoundingClientRect = () =>
      ({
        left: drawn.x,
        top: drawn.y,
        width: 2000 * drawn.scale,
        height: 1000 * drawn.scale,
      }) as DOMRect;
    // A line of a picture is a path in its drawing, not an HTML element.
    let element: HTMLElement | SVGElement;
    if (svg) {
      const drawing = document.createElementNS(SVG, "svg");
      element = document.createElementNS(SVG, "path");
      drawing.append(element);
      world.append(drawing);
    } else {
      element = document.createElement("button");
      world.append(element);
    }
    element.getBoundingClientRect = () =>
      ({
        ...rect,
        right: rect.left + rect.width,
        bottom: rect.top + rect.height,
      }) as DOMRect;
    const matches = element.matches.bind(element);
    vi.spyOn(element, "matches").mockImplementation((selector: string) =>
      selector === ":focus-visible" ? keyboard : matches(selector),
    );
    return element;
  };
  const focusOn = (
    handlers: { focusin: (event: FocusEvent) => void },
    element: HTMLElement | SVGElement,
  ) => {
    const event = new FocusEvent("focusin", { bubbles: true });
    Object.defineProperty(event, "target", { value: element });
    handlers.focusin(event);
  };

  it("puts back what the browser scrolls", async () => {
    const { box, handlers, view, stop } = await panZoom();
    const before = { ...view.value };
    box.scrollTop = 120;
    box.scrollLeft = 30;

    handlers.scroll();

    expect(box.scrollTop).toBe(0);
    expect(box.scrollLeft).toBe(0);
    expect(view.value).toEqual(before);
    stop();
  });

  it("pans to what the keyboard went to, just far enough", async () => {
    const { box, handlers, view, stop } = await panZoom();
    const before = { ...view.value };
    const below = inBox(
      box,
      { left: 100, top: 600, width: 80, height: 40 },
      before,
    );

    focusOn(handlers, below);

    // Its end comes in over the edge, with the fit's margin.
    expect(view.value.x).toBe(before.x);
    expect(view.value.y).toBe(before.y - (640 - (548 - FIT_MARGIN)));
    stop();
  });

  it("pans a line the keyboard went to out from under the cut of a picture", async () => {
    // A picture cut at 400 in its box of 548: a line at 420 is hidden.
    const { box, handlers, view, stop } = await panZoom({
      shown: (size) => ({ ...size, height: 400 }),
    });
    const before = { ...view.value };
    const line = inBox(
      box,
      { left: 100, top: 420, width: 80, height: 20 },
      before,
      true,
      true,
    );
    expect(line).toBeInstanceOf(SVGElement);
    line.dataset.xrayRevealSpot = "";

    focusOn(handlers, line);

    // Its end comes in over the cut, with the fit's margin.
    expect(view.value.y).toBe(before.y - (440 - (400 - FIT_MARGIN)));
    stop();
  });

  it("leaves the picture where it is for focus from a pointer", async () => {
    const { box, handlers, view, stop } = await panZoom();
    const before = { ...view.value };
    const below = inBox(
      box,
      { left: 100, top: 520, width: 80, height: 40 },
      before,
      false,
    );
    box.scrollTop = 40;

    focusOn(handlers, below);

    expect(view.value).toEqual(before);
    expect(box.scrollTop).toBe(0);
    stop();
  });

  it("pans what the keyboard went to out from under what floats over the top", async () => {
    const { box, handlers, view, stop } = await panZoom({ top: 150 });
    const before = { ...view.value };
    const under = inBox(
      box,
      { left: 100, top: 100, width: 80, height: 40 },
      before,
    );

    focusOn(handlers, under);

    expect(view.value.y).toBe(before.y + 50);
    stop();
  });

  it("leaves the picture where it is for a control that floats over it", async () => {
    const { box, handlers, view, stop } = await panZoom();
    handlers.keydown(key("ArrowUp"));
    const before = { ...view.value };
    // Zoom buttons in a corner of the box: they do not move along.
    const corner = document.createElement("div");
    box.append(corner);
    const zoom = document.createElement("button");
    corner.append(zoom);
    // As wide as the picture is drawn, so its zoom button would read as a
    // spot near the bottom of the picture, out of view.
    corner.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 1000, height: 500 }) as DOMRect;
    zoom.getBoundingClientRect = () =>
      ({ left: 900, top: 480, width: 40, height: 40 }) as DOMRect;
    vi.spyOn(zoom, "matches").mockReturnValue(true);

    focusOn(handlers, zoom);

    expect(view.value).toEqual(before);
    stop();
  });

  it("pans from where the picture goes, also while it still glides there", async () => {
    const { box, handlers, view, stop } = await panZoom();
    handlers.keydown(key("ArrowUp"));
    const going = { ...view.value };
    // Halfway the glide, the picture is drawn 30 pixels short of it, and
    // what got focus is drawn along with it.
    const drawn = { ...going, y: going.y - 30 };
    const below = inBox(
      box,
      { left: 100, top: 600 - 30, width: 80, height: 40 },
      drawn,
    );

    focusOn(handlers, below);

    // As if it had arrived: its end comes in over the edge, no further.
    expect(view.value.y).toBe(going.y - (640 - (548 - FIT_MARGIN)));
    stop();
  });

  it("shows something that only just fits the box whole, with less room around it", () => {
    const view = { scale: 1, x: 0, y: 0 };
    const box = { width: 400, height: 300 };

    // 380 pixels in a 400-pixel box: 10 pixels on either side, not 24.
    const { dx } = revealSpot(
      { x: 500, y: 10, width: 380, height: 10 },
      view,
      box,
    );
    expect(500 + dx).toBe(10);
    expect(500 + dx + 380).toBe(390);
  });

  it("keeps what it shows out from under what floats over the top", () => {
    const view = { scale: 1, x: 0, y: 0 };
    const box = { width: 400, height: 300 };

    // Under a bar 120 pixels tall: it comes down to just under it.
    expect(
      revealSpot({ x: 10, y: 60, width: 20, height: 20 }, view, box, 120).dy,
    ).toBe(60);
    // Under it already: nothing moves.
    expect(
      revealSpot({ x: 10, y: 130, width: 20, height: 20 }, view, box, 120),
    ).toEqual({ dx: 0, dy: 0 });
  });

  it("shows the start of something larger than the box, and what is before it", () => {
    const view = { scale: 1, x: 0, y: 0 };
    const box = { width: 400, height: 300 };

    expect(
      revealSpot({ x: 0, y: 500, width: 10, height: 900 }, view, box).dy,
    ).toBe(FIT_MARGIN - 500);
    expect(
      revealSpot({ x: 0, y: -100, width: 10, height: 40 }, view, box).dy,
    ).toBe(FIT_MARGIN + 100);
    expect(
      revealSpot({ x: 10, y: 10, width: 10, height: 40 }, view, box),
    ).toEqual({ dx: 0, dy: 0 });
  });
});
