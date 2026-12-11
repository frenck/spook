/**
 * Panning and zooming a picture inside a box, the way a map does it.
 *
 * The picture fits the box the first time it shows, and again when the box
 * changes size, until somebody moves it themselves. After that it stays
 * where they put it: nothing moves without being asked. Fit brings it back.
 *
 * - Drag with a mouse, a pen or one finger to pan. Two fingers pinch.
 * - Scrolling pans. With Ctrl or ⌘ held, or a pinch on a trackpad, it zooms
 *   around the pointer.
 * - The keyboard, on the box: + and - zoom, 0 fits, the arrows pan.
 * - The buttons zoom around the middle, and fit.
 * - Tab to something in it that is out of view, and it pans there. The box
 *   itself never scrolls: what the browser scrolls, it puts back.
 *
 * A zoom from a button or a key glides, unless the browser asks for less
 * motion. A drag never glides: it follows the hand.
 */
import {
  computed,
  onScopeDispose,
  ref,
  toValue,
  watch,
  type MaybeRefOrGetter,
  type Ref,
  type ShallowRef,
} from "vue";

export const MIN_SCALE = 0.2;
export const MAX_SCALE = 2.5;
/** What one press of plus or minus does. */
export const STEP = 1.25;
/** What one press of an arrow pans, in screen pixels. */
export const PAN_STEP = 60;
/** The room kept around the picture when it fits. */
export const FIT_MARGIN = 24;
/** A pointer that moved less than this did not drag: it selected. */
export const DRAG_THRESHOLD = 4;
/** A line of a wheel that turns by lines, in pixels. */
export const LINE_HEIGHT = 16;

// `WheelEvent.deltaMode`, without needing a browser to read them from.
const LINE = 1;
const PAGE = 2;

export interface Size {
  width: number;
  height: number;
}

export interface View {
  scale: number;
  x: number;
  y: number;
}

const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, value));

/**
 * The view that shows the whole picture in the box, in the middle. Never
 * larger than life: a small home is not blown up.
 *
 * With `top`, the picture starts that far down the box instead, under what
 * floats over it, in the middle only from side to side: a short picture
 * starts where a tall one does.
 */
export const fitView = (picture: Size, box: Size, top?: number): View => {
  const height =
    top === undefined
      ? box.height - 2 * FIT_MARGIN
      : box.height - top - FIT_MARGIN;
  const scale = clamp(
    Math.min(
      (box.width - 2 * FIT_MARGIN) / picture.width,
      height / picture.height,
      1,
    ),
    MIN_SCALE,
    MAX_SCALE,
  );
  return {
    scale,
    x: (box.width - picture.width * scale) / 2,
    y: top ?? (box.height - picture.height * scale) / 2,
  };
};

/**
 * Whether a picture in this view ends above what floats over the bottom of
 * its box, `bottom` pixels up from the box's end.
 */
export const endsAbove = (
  view: View,
  picture: Size,
  box: Size,
  bottom: number,
): boolean => view.y + picture.height * view.scale <= box.height - bottom;

/**
 * The scale `fitWidth` opens a picture this wide at, in a box this wide.
 * What wraps to the width that is in view can wrap to this: it does not
 * change while the picture pans or zooms.
 */
export const fitScale = (
  options: { smallest: number; largest: number },
  pictureWidth: number,
  boxWidth: number,
): number =>
  clamp(
    (boxWidth - 2 * FIT_MARGIN) / pictureWidth,
    options.smallest,
    options.largest,
  );

/**
 * The view that shows every card of a picture side by side, at `smallest`
 * or larger. A picture wider than that opens on its first card and the
 * cards nearest it, each whole: never on half a card. From the top, under
 * what floats over it, like `fitWidth`.
 *
 * Names that stay readable win over a whole card: a first card wider than
 * the box at `smallest` opens on its start, and pans to the rest.
 */
export const fitCards =
  (options: { top: number; smallest: number; largest: number }) =>
  (picture: Size, box: Size, cards: { x: number; width: number }[]): View => {
    const roomy = box.width - 2 * FIT_MARGIN;
    const first = cards[0];
    if (first === undefined || roomy / picture.width >= options.smallest) {
      return fitWidth(options)(picture, box);
    }
    const widest = roomy / options.smallest;
    // A card's end is a place to stop only when no other card goes on
    // past it, like a node under the rooms ending halfway one.
    const crossed = (at: number) =>
      cards.some((card) => card.x < at && at < card.x + card.width);
    const end = Math.max(
      first.x + first.width,
      ...cards
        .map((card) => card.x + card.width)
        .filter((cardEnd) => cardEnd <= widest && !crossed(cardEnd)),
    );
    return {
      scale: fitScale(options, end, box.width),
      x: FIT_MARGIN,
      y: options.top,
    };
  };

/** Room around a spot a fit keeps in view, for what is drawn there. */
const KEEP_ROOM = 80;

/**
 * The view that fills the width of the box, from the top, under what
 * floats there. Never so small that a name is hard to read, nor larger
 * than a little over life: a picture wider than that pans.
 *
 * A picture that does not fit opens on its start, or on its end when
 * `keep`, a spot in it, is in the half nearer the end: what matters most
 * is in view first. Never higher than `top`, not even for a spot further
 * down than the box reaches: nothing of the picture lies under what floats
 * over it at rest, and the spot is a pan away.
 */
export const fitWidth =
  (options: { top: number; smallest: number; largest: number }) =>
  (picture: Size, box: Size, keep?: { x: number; y: number }): View => {
    const scale = fitScale(options, picture.width, box.width);
    const y = options.top;

    const left = (box.width - picture.width * scale) / 2;
    if (left >= FIT_MARGIN) {
      return { scale, x: left, y };
    }

    const atEnd = keep !== undefined && keep.x > picture.width / 2;
    let x = atEnd ? box.width - FIT_MARGIN - picture.width * scale : FIT_MARGIN;
    if (keep) {
      // From an end, a spot near the middle of a wide picture can still be
      // out of view: then the picture moves just far enough to show it.
      const at = x + keep.x * scale;
      const low = FIT_MARGIN + KEEP_ROOM;
      const high = box.width - FIT_MARGIN - KEEP_ROOM;
      x += at < low ? low - at : at > high ? high - at : 0;
      // Never past either end of the picture: near an end, the end shows it.
      const end = box.width - FIT_MARGIN - picture.width * scale;
      x = clamp(x, end, FIT_MARGIN);
    }
    return { scale, x, y };
  };

/** The view zoomed to this scale, with the point at `at` in the box staying put. */
export const zoomView = (
  view: View,
  scale: number,
  at: { x: number; y: number },
): View => {
  const next = clamp(scale, MIN_SCALE, MAX_SCALE);
  const ratio = next / view.scale;
  return {
    scale: next,
    x: at.x - (at.x - view.x) * ratio,
    y: at.y - (at.y - view.y) * ratio,
  };
};

export const prefersLessMotion = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** How a picture fits its box. One object, so another way to fit is a key. */
export interface PanZoomOptions {
  /**
   * Where the top of the picture goes when it fits, see `fitView`. Live,
   * like the height of what floats over it: it fits again when it changes,
   * also with `fit`, which then reads it itself. Not once someone moved the
   * picture: where they put it, it stays.
   */
  top?: MaybeRefOrGetter<number | undefined>;
  /** How the picture fits instead, for one that reads better wide than whole. */
  fit?: (picture: Size, box: Size) => View;
  /**
   * The whole picture, on request, for one that rests larger than that so
   * it reads. Undefined when it shows whole at rest already: then Fit
   * only fits.
   */
  whole?: (picture: Size, box: Size) => View | undefined;
  /**
   * How far to pan to show `spot`, a part of the picture the keyboard went
   * to, in the picture's own pixels. Without, just far enough to show it
   * whole, see `revealSpot`.
   */
  reveal?: (
    spot: Spot,
    view: View,
    box: Size,
    top: number,
  ) => { dx: number; dy: number };
  /**
   * How much of the box shows the picture, for one cut shorter than its
   * box: what the keyboard goes to is shown above the cut. Without, all
   * of the box.
   */
  shown?: (box: Size) => Size;
}

/** A part of the picture, in its own pixels. */
export interface Spot {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * How far to pan to show `spot` whole, with the fit's margin, or its start
 * when it is larger than the box. Nothing when it is in view already.
 * Never under what floats over the top, `top` pixels down the box.
 */
export const revealSpot = (
  spot: Spot,
  view: View,
  box: Size,
  top = 0,
): { dx: number; dy: number } => {
  const along = (start: number, length: number, room: number, lead = 0) => {
    const from = start;
    const to = start + length;
    if (from >= lead && to <= room) {
      return 0;
    }

    // The fit's margin around it, less when it only just fits: whole wins
    // over the room around it. A spot larger than the box keeps the margin
    // before its start. Under what floats over the top, that is the start.
    const space = room - lead;
    const margin =
      length > space
        ? FIT_MARGIN
        : Math.min(FIT_MARGIN, Math.max(0, (space - length) / 2));
    const first = lead > 0 ? lead : margin;

    // Before the box, its start comes in. Past it, its end, unless that
    // would push its start out: a spot larger than the box shows its start.
    const toItsStart = first - from;
    const toItsEnd = room - margin - to;
    return from < lead || from + toItsEnd < first ? toItsStart : toItsEnd;
  };
  return {
    dx: along(view.x + spot.x * view.scale, spot.width * view.scale, box.width),
    dy: along(
      view.y + spot.y * view.scale,
      spot.height * view.scale,
      box.height,
      top,
    ),
  };
};

export const usePanZoom = (
  box: Readonly<ShallowRef<HTMLElement | null | undefined>>,
  picture: Readonly<Ref<Size>>,
  options: PanZoomOptions = {},
) => {
  const view = ref<View>({ scale: 1, x: 0, y: 0 });
  /** True once somebody moved the picture themselves. */
  const moved = ref(false);
  /** The next change glides. */
  const gliding = ref(false);
  const boxSize = ref<Size>({ width: 0, height: 0 });
  /**
   * True from a Fit that showed the whole picture until the Fit that goes
   * back. A move in between leaves it: the picture keeps the room it got.
   */
  const showingWhole = ref(false);

  const wholeView = () => options.whole?.(picture.value, boxSize.value);

  const fit = (glide = false) => {
    if (boxSize.value.width === 0 || picture.value.width === 0) {
      return;
    }
    gliding.value = glide && !prefersLessMotion();
    const whole = showingWhole.value ? wholeView() : undefined;
    if (whole) {
      view.value = whole;
      return;
    }

    view.value = options.fit
      ? options.fit(picture.value, boxSize.value)
      : fitView(picture.value, boxSize.value, toValue(options.top));
  };

  /** Whether Fit shows the whole picture now, rather than going back. */
  const fitShowsWhole = computed(
    () => wholeView() !== undefined && !(showingWhole.value && !moved.value),
  );

  /**
   * Fit, from a button or a key. A picture that rests larger than whole
   * shows whole, and the next Fit takes it back. Moved in between, Fit
   * shows it whole again first: nobody is left in a picture moved away.
   */
  const fitAgain = () => {
    showingWhole.value = fitShowsWhole.value;
    moved.value = false;
    fit(true);
  };

  const middle = () => ({
    x: boxSize.value.width / 2,
    y: boxSize.value.height / 2,
  });

  const zoomBy = (factor: number, at = middle(), glide = true) => {
    moved.value = true;
    gliding.value = glide && !prefersLessMotion();
    view.value = zoomView(view.value, view.value.scale * factor, at);
  };

  const panBy = (dx: number, dy: number, glide = false) => {
    moved.value = true;
    gliding.value = glide && !prefersLessMotion();
    view.value = { ...view.value, x: view.value.x + dx, y: view.value.y + dy };
  };

  // A whole picture that no longer fits, like on a phone turned on its
  // side, goes back to rest: never a box kept for what it cannot show.
  const canShowWhole = computed(() => wholeView() !== undefined);
  watch(canShowWhole, (can) => {
    if (!can && showingWhole.value) {
      showingWhole.value = false;
      moved.value = false;
      fit();
    }
  });

  // Fits while nobody moved it: the first time, and when the box or the
  // picture changes size. Once moved, it stays.
  watch(
    [boxSize, picture, () => toValue(options.top)],
    () => {
      if (!moved.value) {
        fit();
      }
    },
    { deep: true },
  );

  let observer: ResizeObserver | undefined;
  watch(
    box,
    (element) => {
      observer?.disconnect();
      observer = undefined;
      if (!element) {
        return;
      }
      const measure = () => {
        boxSize.value = {
          width: element.clientWidth,
          height: element.clientHeight,
        };
      };
      measure();
      if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver(measure);
        observer.observe(element);
      }
    },
    { immediate: true },
  );
  onScopeDispose(() => observer?.disconnect());

  // The pointers on the box right now, for a drag or a pinch.
  const pointers = new Map<number, { x: number; y: number }>();
  let travelled = 0;
  /** Whether the last pointer that let go dragged, rather than selected. */
  const dragged = ref(false);

  const local = (event: { clientX: number; clientY: number }) => {
    const rect = box.value?.getBoundingClientRect();
    return {
      x: event.clientX - (rect?.left ?? 0),
      y: event.clientY - (rect?.top ?? 0),
    };
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    pointers.set(event.pointerId, local(event));
    if (pointers.size === 1) {
      travelled = 0;
      dragged.value = false;
    }
  };

  const onPointerMove = (event: PointerEvent) => {
    const before = pointers.get(event.pointerId);
    if (!before) {
      return;
    }
    const now = local(event);

    if (pointers.size === 1) {
      const dx = now.x - before.x;
      const dy = now.y - before.y;
      travelled += Math.abs(dx) + Math.abs(dy);
      if (travelled >= DRAG_THRESHOLD) {
        // Held from here on, so the drag goes on outside the box.
        if (!dragged.value) {
          box.value?.setPointerCapture?.(event.pointerId);
        }
        dragged.value = true;
        panBy(dx, dy);
      }
      pointers.set(event.pointerId, now);
      return;
    }

    // Two fingers: zoom by how far apart they went, around where their
    // middle was, then follow the middle where it went. That keeps the
    // picture under the fingers, also when only one of them moves.
    const [other] = [...pointers.entries()].filter(
      ([id]) => id !== event.pointerId,
    );
    if (!other) {
      return;
    }

    const [, otherAt] = other;
    const apart = Math.hypot(before.x - otherAt.x, before.y - otherAt.y);
    const nowApart = Math.hypot(now.x - otherAt.x, now.y - otherAt.y);
    pointers.set(event.pointerId, now);
    if (apart > 0) {
      dragged.value = true;
      const middleBefore = {
        x: (before.x + otherAt.x) / 2,
        y: (before.y + otherAt.y) / 2,
      };
      const middleNow = {
        x: (now.x + otherAt.x) / 2,
        y: (now.y + otherAt.y) / 2,
      };
      zoomBy(nowApart / apart, middleBefore, false);
      panBy(middleNow.x - middleBefore.x, middleNow.y - middleBefore.y);
    }
  };

  const onPointerUp = (event: PointerEvent) => {
    pointers.delete(event.pointerId);
  };

  // A gesture the browser took over ends without a select after it. Nothing
  // is left to swallow: the next select, like on zoom, is meant.
  const onPointerCancel = (event: PointerEvent) => {
    pointers.delete(event.pointerId);
    dragged.value = false;
  };

  // Links are dragged by the browser on their own, which would take the
  // pointer from a pan that starts on an area.
  const onDragStart = (event: DragEvent) => {
    event.preventDefault();
  };

  /** A wheel's turn in pixels: some count lines, or whole pages. */
  const pixelsOf = (event: WheelEvent) => {
    let unit = 1;
    if (event.deltaMode === LINE) {
      unit = LINE_HEIGHT;
    } else if (event.deltaMode === PAGE) {
      unit = boxSize.value.height || LINE_HEIGHT;
    }
    return { x: event.deltaX * unit, y: event.deltaY * unit };
  };

  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    const delta = pixelsOf(event);
    if (event.ctrlKey || event.metaKey) {
      zoomBy(Math.exp(-delta.y / 300), local(event), false);
      return;
    }
    panBy(-delta.x, -delta.y);
  };

  /** A select right after a drag was the end of the drag: it goes nowhere. */
  const onClickCapture = (event: MouseEvent) => {
    if (dragged.value) {
      event.preventDefault();
      event.stopPropagation();
      dragged.value = false;
    }
  };

  const onKeydown = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const handled: Record<string, () => void> = {
      "+": () => zoomBy(STEP),
      "=": () => zoomBy(STEP),
      "-": () => zoomBy(1 / STEP),
      _: () => zoomBy(1 / STEP),
      "0": fitAgain,
      ArrowLeft: () => panBy(PAN_STEP, 0, true),
      ArrowRight: () => panBy(-PAN_STEP, 0, true),
      ArrowUp: () => panBy(0, PAN_STEP, true),
      ArrowDown: () => panBy(0, -PAN_STEP, true),
    };
    const action = handled[event.key];
    if (action) {
      event.preventDefault();
      action();
    }
  };

  // A box that hides what overflows still scrolls, for the browser: to show
  // what got focus, or what it found on the page. The picture pans
  // instead, so the box goes back.
  const onScroll = () => {
    const element = box.value;
    if (element && (element.scrollTop !== 0 || element.scrollLeft !== 0)) {
      element.scrollTop = 0;
      element.scrollLeft = 0;
    }
  };

  /**
   * Focus from the keyboard pans to what got it. Not from a pointer: what
   * was pressed would move away under it, and the select would miss.
   */
  const onFocusin = (event: FocusEvent) => {
    onScroll();
    const target = event.target;
    const element = box.value;
    // A line of a picture is an SVG element, and takes the focus too.
    if (
      !(target instanceof HTMLElement || target instanceof SVGElement) ||
      !element ||
      target === element ||
      !target.matches(":focus-visible")
    ) {
      return;
    }

    // Where it is in the picture, measured against the picture as it is
    // drawn now: while it glides, that is not yet where `view` says it
    // goes. Only what moves along with the picture, in its world: what
    // floats over it, like the zoom in a corner, stays where it is.
    const world =
      target.parentElement?.closest<HTMLElement>("[data-xray-world]");
    if (!world || !element.contains(world)) {
      return;
    }

    const drawn = world.getBoundingClientRect();
    const scale = drawn.width / picture.value.width;
    if (!(scale > 0)) {
      return;
    }

    const rect = target.getBoundingClientRect();
    const spot = {
      x: (rect.left - drawn.left) / scale,
      y: (rect.top - drawn.top) / scale,
      width: rect.width / scale,
      height: rect.height / scale,
    };
    // A line goes only as far as it takes to show it: a room's whole row
    // would undo a pan by hand for nothing.
    // Above the cut, for a picture cut shorter than its box.
    const { dx, dy } = target.closest("[data-xray-reveal-spot]")
      ? revealSpot(
          spot,
          view.value,
          options.shown?.(boxSize.value) ?? boxSize.value,
          toValue(options.top) ?? 0,
        )
      : (options.reveal ?? revealSpot)(
          spot,
          view.value,
          boxSize.value,
          toValue(options.top) ?? 0,
        );
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
      panBy(dx, dy, true);
    }
  };

  const transform = computed(
    () =>
      `translate(${view.value.x}px, ${view.value.y}px) scale(${view.value.scale})`,
  );

  return {
    view,
    transform,
    gliding,
    zoomIn: () => zoomBy(STEP),
    zoomOut: () => zoomBy(1 / STEP),
    fit: fitAgain,
    /** Whether the box has room for the whole picture now. */
    showingWhole,
    fitShowsWhole,
    /** Whether the picture can show whole on request at all. */
    canShowWhole,
    /** Moves the picture this far, gliding, as a person would. */
    panBy: (dx: number, dy: number) => panBy(dx, dy, true),
    /** Whether a person moved the picture since it last came to rest. */
    moved: computed(() => moved.value),
    canZoomIn: computed(() => view.value.scale < MAX_SCALE),
    canZoomOut: computed(() => view.value.scale > MIN_SCALE),
    handlers: {
      pointerdown: onPointerDown,
      pointermove: onPointerMove,
      pointerup: onPointerUp,
      pointercancel: onPointerCancel,
      dragstart: onDragStart,
      wheel: onWheel,
      keydown: onKeydown,
      scroll: onScroll,
      focusin: onFocusin,
    },
    onClickCapture,
  };
};
