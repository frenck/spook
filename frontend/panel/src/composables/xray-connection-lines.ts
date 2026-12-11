/**
 * The lines of Connections as something to point at, walk and pick: the
 * same on the whole home, a floor and a room. Which lines step forward,
 * which one the card under the picture says in words, the keyboard's walk
 * from line to line, and a tap that picks the line under it, then the next
 * one there.
 *
 * `XrayConnectionLines.vue` draws them, `XrayConnectionsKey.vue` is the
 * legend and the card. Each page gives what only it knows: where a line's
 * device is in its order, a line's ends and its words, and how to move
 * its picture.
 *
 * Picked by any means, a line is said once, in a live region: a screen
 * reader hears what the card says. Let go, the focus goes back to the
 * line, or to the picture when the line is gone. A tap focuses the line
 * too, and only the keyboard shows that: `:focus-visible`.
 */
import {
  computed,
  nextTick,
  onScopeDispose,
  ref,
  shallowRef,
  watch,
} from "vue";
import {
  cardPlacement,
  EMPHASIS,
  dashOf,
  linesOf,
  nextPick,
  TUBE,
  walkOrder,
  widthOf,
  type LineLook,
  type LinePicture,
} from "../xray-connections-drawing";
import { insideSafeTriangle, onBox, type Box } from "../xray-safe-triangle";
import type { Translate } from "./strings";

/** Longer than a glide of the picture takes, see `.xray-world.gliding`. */
const GLIDE_WAIT = 400;
/**
 * How long a mouse on its way to a line's card may rest on another line
 * before that one takes over: it stopped there, it is not on its way.
 */
export const HEADING_REST = 400;

export interface ConnectionLinesOptions<Line extends LineLook> {
  /** The lines as placed, with the trunks they share. */
  picture: () => LinePicture<Line> | undefined;
  /** Where a line's device is in the order of the picture, for the walk. */
  placeOf: (line: Line) => number | undefined;
  /** The devices at the ends of a line. */
  endsOf: (line: Line) => readonly (string | undefined)[];
  /** A line in words: who to whom, then the rest. */
  sentences: (line: Line) => { title: string; facts: string[] };
  /** The picture: the focus goes there when its line is gone. */
  pictureElement: () => HTMLElement | null | undefined;
  /** What is pinned over the top of the picture: its bars, and words. */
  overTop: () => Element | null | undefined;
  /** Moves the picture, by this much on the screen. */
  panBy: (dx: number, dy: number) => void;
  /**
   * Where the picture is on the screen, as drawn: its transform, and
   * whether it glides there.
   */
  view: () => { transform: string; gliding: boolean } | undefined;
  t: Translate;
}

/**
 * Whether the focus shows: given by the keyboard, not by a press. A
 * browser that cannot say is taken at its word: it shows.
 */
const focusShows = (element: Element): boolean => {
  try {
    return element.matches(":focus-visible");
  } catch {
    return true;
  }
};

export const useConnectionLines = <Line extends LineLook>(
  options: ConnectionLinesOptions<Line>,
) => {
  const { t } = options;

  /** Where the lines can be hit, one tab stop for all of them. */
  const hits = shallowRef<HTMLElement | null>(null);
  /** Where the legend and the card share a place, under the picture. */
  const place = shallowRef<HTMLElement | null>(null);

  const placed = computed(() => options.picture()?.lines ?? []);
  const byKey = computed(
    () => new Map(placed.value.map((each) => [each.line.key, each])),
  );
  const lineKeys = computed(() => new Set(byKey.value.keys()));

  /**
   * The lines pulled forward, by key: the ones pointed at (a line, a trunk
   * with all its lines, a device with every line it ends), else the line
   * with the focus the keyboard gave, else the one picked.
   */
  const pointedLines = ref<string[]>();
  const focusedLine = ref<string>();
  /**
   * The line picked, and where it is among the lines under the spot it was
   * picked at: `under`, topmost first, and `at`, that spot.
   */
  const picked = ref<{
    key: string;
    index: number;
    count: number;
    under?: readonly string[];
    at?: { root: Document | ShadowRoot; x: number; y: number };
  }>();
  /** Whether the legend is open on a phone; anywhere wider it always is. */
  const legendOpen = ref(false);
  const toggleLegend = () => {
    legendOpen.value = !legendOpen.value;
    // The card takes the legend's place: opened, the legend shows instead.
    if (legendOpen.value) {
      picked.value = undefined;
      pointedLines.value = undefined;
    }
  };

  // The components that draw them hand their elements over here.
  const holdHits = (element: unknown) => {
    hits.value = element instanceof HTMLElement ? element : null;
  };
  const holdPlace = (element: unknown) => {
    place.value = element instanceof HTMLElement ? element : null;
    // The card's place went with the picture, List took it: no card to
    // head for any more.
    if (!place.value) {
      interruptHeading();
    }
  };

  // A line that went is no line to show: a live change can take it.
  const pickedNow = computed(() =>
    picked.value && lineKeys.value.has(picked.value.key)
      ? picked.value
      : undefined,
  );
  const forward = computed((): Set<string> | undefined => {
    const pointedNow = pointedLines.value?.filter((key) =>
      lineKeys.value.has(key),
    );
    if (pointedNow?.length) {
      return new Set(pointedNow);
    }
    if (focusedLine.value && lineKeys.value.has(focusedLine.value)) {
      return new Set([focusedLine.value]);
    }
    return pickedNow.value ? new Set([pickedNow.value.key]) : undefined;
  });
  /** The ends of what is pulled forward: their icons stand out. */
  const forwardEnds = computed(() => {
    const ends = new Set<string>();
    for (const { line } of placed.value) {
      if (forward.value?.has(line.key)) {
        for (const end of options.endsOf(line)) {
          if (end !== undefined) {
            ends.add(end);
          }
        }
      }
    }
    return ends;
  });

  /**
   * Point at lines, with a mouse or a pen. A finger does not hover: its
   * enter comes with the tap, and would open the card under the finger
   * before the tap lands. A tap picks instead. Leaving a line for its
   * card keeps the card: see `headForTheCard`.
   */
  const point = (event: PointerEvent, keys: string[] | undefined) => {
    if (event.pointerType === "touch") {
      return;
    }

    if (keys !== undefined) {
      trackOnLine(event);
    }

    // On its way to a card, what the pointer crosses waits its turn.
    if (heading) {
      heading.waiting = keys;
      return;
    }

    if (keys === undefined && headForTheCard(event)) {
      return;
    }
    pointedLines.value = keys;
  };

  /**
   * A mouse on its way from a line to that line's card, under the picture:
   * where it left the line, and what it crossed since, which waits. The
   * line stays in `pointedLines` meanwhile, the one place that says what
   * is previewed: anything that changes it ends this. See
   * `insideSafeTriangle`.
   */
  let heading:
    { from: { x: number; y: number }; waiting?: string[] } | undefined;
  let restTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * Where the pointer last was on a line, or on a device that points at
   * its lines. The leave is already off it: the way to the card starts
   * here, so a leave sideways or away from the card holds nothing.
   */
  let lastOnLine: { x: number; y: number } | undefined;

  /** The pointer moved on a line, or on a device. */
  const trackOnLine = (event: PointerEvent) => {
    lastOnLine = { x: event.clientX, y: event.clientY };
  };

  /** The card as it is now: a live change can grow or shrink it on the way. */
  const cardBox = (): Box | undefined =>
    place.value
      ?.querySelector("[data-xray-line-card]")
      ?.getBoundingClientRect();

  const stopHeading = () => {
    if (!heading) {
      return;
    }
    heading = undefined;
    clearTimeout(restTimer);
    restTimer = undefined;
    window.removeEventListener("pointermove", onHeadingMove, { capture: true });
    window.removeEventListener("scroll", interruptHeading, { capture: true });
    window.removeEventListener("keydown", onHeadingKey, { capture: true });
    document.removeEventListener("pointerout", onPointerOut, { capture: true });
  };
  /** Where the pointer is now takes over: a line it stayed on, or nothing. */
  const arrive = () => {
    const waiting = heading?.waiting;
    stopHeading();
    pointedLines.value = waiting;
  };
  /**
   * The picture or the page moved under the pointer: where it left the
   * line says nothing anymore. The card goes, as it would have on the
   * leave.
   */
  const interruptHeading = () => {
    if (heading) {
      stopHeading();
      pointedLines.value = undefined;
    }
  };

  /**
   * Any key: the keyboard takes over from the mouse on its way. Escape is
   * the page's: it lets go of the card first, as `escape` does, and only of
   * that. Ended here, before the page sees it, the same Escape would go on
   * to close what the card sat over, like the weak links.
   */
  const onHeadingKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape") {
      interruptHeading();
    }
  };

  /**
   * The pointer left the page, or the panel's frame: no move comes after
   * to end the way to the card. Leaving to nothing in this document has no
   * related target.
   */
  const onPointerOut = (event: PointerEvent) => {
    if (event.relatedTarget === null) {
      interruptHeading();
    }
  };

  /** Leaving a line with its card shown: held, while on the way to it. */
  const headForTheCard = (event: PointerEvent): boolean => {
    // Left the line straight out of the page, or the panel's frame: the
    // page's own leave came first, and no move follows to end the way.
    if (event.relatedTarget === null) {
      return false;
    }

    const box = cardBox();
    const leftAt = { x: event.clientX, y: event.clientY };
    const from = lastOnLine ?? leftAt;
    lastOnLine = undefined;
    // Off the line already: the leave itself has to be on the way. A card
    // not measured yet holds nothing.
    if (
      !pointedLines.value?.length ||
      !box ||
      !insideSafeTriangle(from, box, leftAt)
    ) {
      return false;
    }

    heading = { from };
    window.addEventListener("pointermove", onHeadingMove, {
      capture: true,
      passive: true,
    });
    window.addEventListener("scroll", interruptHeading, {
      capture: true,
      passive: true,
    });
    window.addEventListener("keydown", onHeadingKey, {
      capture: true,
      passive: true,
    });
    document.addEventListener("pointerout", onPointerOut, {
      capture: true,
      passive: true,
    });
    return true;
  };

  const onHeadingMove = (event: PointerEvent) => {
    if (!heading) {
      return;
    }

    const box = cardBox();
    const at = { x: event.clientX, y: event.clientY };
    if (!box || !insideSafeTriangle(heading.from, box, at)) {
      arrive();
      return;
    }

    // Resting on the way, not on the card: what it rests on takes over.
    clearTimeout(restTimer);
    restTimer = onBox(box, at)
      ? undefined
      : setTimeout(() => {
          if (heading?.waiting !== undefined) {
            arrive();
          }
        }, HEADING_REST);
  };

  // Whatever changes what is previewed ends the way to the card: a click
  // or a tap, Escape, any other key, a pointer that arrived.
  watch(pointedLines, stopHeading, { flush: "sync" });
  // A pan or a zoom moves the picture under the pointer.
  watch(() => options.view()?.transform, interruptHeading);
  onScopeDispose(stopHeading);

  /** Point at a device: every line it ends steps forward. */
  const pointAtDevice = (event: PointerEvent, device: string | undefined) =>
    point(
      event,
      device === undefined
        ? undefined
        : linesOf(
            placed.value.map((each) => each.line),
            options.endsOf,
            device,
          ),
    );

  /** The lines in the order the keyboard walks them. */
  const walked = computed(() => walkOrder(placed.value, options.placeOf));
  const current = ref<string>();
  const tabStop = computed(() =>
    current.value !== undefined && byKey.value.has(current.value)
      ? current.value
      : walked.value[0]?.line.key,
  );
  // A key is JSON, quotes and all: compared as it is, never put in a selector.
  const hitOf = (key: string) =>
    [
      ...(hits.value?.querySelectorAll<SVGElement>("[data-xray-line-hit]") ??
        []),
    ].find((hit) => hit.dataset.xrayLineHit === key);
  const walkTo = async (index: number) => {
    const next = walked.value[index];
    if (!next) {
      return;
    }
    current.value = next.line.key;
    await nextTick();
    hitOf(next.line.key)?.focus();
  };

  /** Let go of the picked line: the focus goes back to it, or the picture. */
  const letGo = async () => {
    const key = picked.value?.key;
    picked.value = undefined;
    if (key === undefined) {
      return;
    }
    await nextTick();
    const hit = hitOf(key);
    if (hit) {
      current.value = key;
      hit.focus({ preventScroll: true });
    } else {
      options.pictureElement()?.focus({ preventScroll: true });
    }
  };

  const onLineFocus = (event: FocusEvent, key: string) => {
    current.value = key;
    // A press focuses a line too: only the keyboard's focus says it, and
    // goes before a line the mouse still rests on.
    if (focusShows(event.target as Element)) {
      focusedLine.value = key;
      pointedLines.value = undefined;
    }
  };
  const onLineBlur = () => {
    focusedLine.value = undefined;
  };

  const onLineKeydown = (event: KeyboardEvent, key: string) => {
    // Alt, Control and Command with a key are the browser's, like Back on
    // Alt and Left: as in the List and the picture's own keys. Not Escape:
    // it lets go with or without, as it does anywhere on the page.
    if (
      (event.altKey || event.ctrlKey || event.metaKey) &&
      event.key !== "Escape"
    ) {
      return;
    }
    const at = walked.value.findIndex((each) => each.line.key === key);
    const last = walked.value.length - 1;
    const to: Record<string, () => number> = {
      ArrowRight: () => Math.min(last, at + 1),
      ArrowDown: () => Math.min(last, at + 1),
      ArrowLeft: () => Math.max(0, at - 1),
      ArrowUp: () => Math.max(0, at - 1),
      Home: () => 0,
      End: () => last,
    };
    const step = to[event.key];
    // The keyboard moves on: a line the mouse still rests on is not the
    // one it goes to, and would keep the card from it.
    if (
      step !== undefined ||
      event.key === "Enter" ||
      event.key === " " ||
      event.key === "Escape"
    ) {
      pointedLines.value = undefined;
    }
    if (step) {
      event.preventDefault();
      // The picture pans on the arrows: here they go from line to line.
      event.stopPropagation();
      void walkTo(step());
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      // A picked line is let go first, and the focus stays on it.
      if (pickedNow.value) {
        void letGo();
        return;
      }
      options.pictureElement()?.focus();
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      picked.value =
        pickedNow.value?.key === key ? undefined : { key, index: 0, count: 1 };
      // Picked by keyboard, the card goes where a tap puts it.
      if (picked.value) {
        void nextTick(() => placeTheCard(key));
      }
    }
  };

  /**
   * Escape anywhere on the page: lets go of a picked line first, then of
   * the lines a mouse points at, then closes the legend of a phone. Says
   * whether it did.
   */
  const escape = (): boolean => {
    if (pickedNow.value) {
      void letGo();
      return true;
    }
    // Pointed at, a line's card takes the legend's place: Escape gives it
    // back, without moving the mouse.
    if (pointedLines.value?.length) {
      pointedLines.value = undefined;
      return true;
    }
    if (legendOpen.value) {
      legendOpen.value = false;
      return true;
    }
    return false;
  };

  /**
   * A tap or a select on the picture: on lines, the first under it is
   * picked, and a next one on the same spot goes on to the next line
   * there. After the last it lets go. Anywhere else, it lets go. A drag is
   * a pan, and never ends in a select: the picture sees to that.
   */
  const linesUnder = (
    root: Document | ShadowRoot,
    x: number,
    y: number,
  ): string[] => {
    const keys: string[] = [];
    // Not every browser finds what is under a point: then nothing is.
    const under = root.elementsFromPoint?.(x, y) ?? [];
    for (const element of under) {
      const data = (element as SVGElement).dataset ?? {};
      const hit = data.xrayLineHit ?? data.xrayTrunkHit;
      if (hit === undefined) {
        continue;
      }
      const members = data.xrayTrunkHit
        ? (options.picture()?.trunks.find((trunk) => trunk.key === hit)
            ?.lines ?? [])
        : [hit];
      for (const key of members) {
        if (!keys.includes(key)) {
          keys.push(key);
        }
      }
    }
    return keys;
  };
  // A live change redraws the picture, a pan, a zoom or a Fit moves it,
  // and a scroll of the page moves it under the spot: what is under the
  // spot of a pick may not be what was, by more ways than a key that went,
  // like a line that moved away or a hit lifted over another. Look again,
  // the way a tap does, once the picture is where it goes: the count, and
  // the next select it promises, stay only while the same lines are there
  // in the same order. The line stays picked.
  const lookAgain = () => {
    const pick = picked.value;
    if (!pick?.at || pick.count < 2) {
      return;
    }

    const under = linesUnder(pick.at.root, pick.at.x, pick.at.y);
    const before = pick.under ?? [];
    if (
      under.length !== before.length ||
      under.some((key, index) => key !== before[index])
    ) {
      picked.value = { key: pick.key, index: 0, count: 1 };
    }
  };
  // Once the picture is where it goes: drawn, and done gliding. Only for
  // the pick it was asked for, not one made since. `gliding` says how the
  // last move was asked for, not that it still runs: only a move waits.
  const lookAgainWhenSettled = async (moved = true) => {
    const pick = picked.value;
    if (!pick?.at || pick.count < 2) {
      return;
    }

    await nextTick();
    if (moved && options.view()?.gliding) {
      await glided();
    }
    if (picked.value === pick) {
      lookAgain();
    }
  };
  watch(
    [() => options.picture(), () => options.view()?.transform],
    ([, transform], [, transformBefore]) =>
      lookAgainWhenSettled(transform !== transformBefore),
  );
  // A scroll of anything around the picture, like the stacked floor page
  // on a tablet, or a resize that moves the frame under the spot: once a
  // frame, laid out by then.
  let frame: number | undefined;
  const lookAgainNextFrame = () => {
    if (frame !== undefined) {
      return;
    }
    frame = requestAnimationFrame(() => {
      frame = undefined;
      lookAgain();
    });
  };
  const stopScroll = () => {
    window.removeEventListener("scroll", lookAgainNextFrame, {
      capture: true,
    });
    if (frame !== undefined) {
      cancelAnimationFrame(frame);
      frame = undefined;
    }
  };
  watch(
    () => picked.value?.at !== undefined && picked.value.count > 1,
    (counting) => {
      if (counting) {
        window.addEventListener("scroll", lookAgainNextFrame, {
          capture: true,
          passive: true,
        });
      } else {
        stopScroll();
      }
    },
  );
  onScopeDispose(stopScroll);

  /**
   * Until a glide of the picture ends: its transition, or longer than it
   * takes (see `.xray-world.gliding`), for a browser that says nothing.
   */
  const glided = () =>
    new Promise<void>((resolve) => {
      const element = options.pictureElement();
      const done = (event?: TransitionEvent) => {
        if (event && event.propertyName !== "transform") {
          return;
        }
        clearTimeout(timer);
        element?.removeEventListener("transitionend", done);
        resolve();
      };
      const timer = setTimeout(done, GLIDE_WAIT);
      element?.addEventListener("transitionend", done);
    });
  const onPictureClick = async (event: MouseEvent) => {
    // A link or a button on the picture does its own thing.
    if ((event.target as Element | null)?.closest?.("a, button")) {
      return;
    }
    // A pick, not a point: the card and what is said go with it.
    pointedLines.value = undefined;

    // A click without a pointer, like a screen reader's, has no place to
    // look under: the line it was sent to, as Enter picks it.
    const sentTo = (event.target as Element | null)?.closest?.<SVGElement>(
      "[data-xray-line-hit]",
    )?.dataset.xrayLineHit;
    if (event.detail === 0 && sentTo !== undefined) {
      picked.value =
        pickedNow.value?.key === sentTo
          ? undefined
          : { key: sentTo, index: 0, count: 1 };
    } else {
      const at = {
        root: (event.currentTarget as Element).getRootNode() as
          Document | ShadowRoot,
        x: event.clientX,
        y: event.clientY,
      };
      const under = linesUnder(at.root, at.x, at.y);
      if (under.length === 0) {
        picked.value = undefined;
        return;
      }
      const next = nextPick(under, pickedNow.value?.key);
      picked.value = next && { ...next, under, at };

      // A tap during a glide counts the lines under a picture on its way:
      // the transform it glides to is set already, so no watch sees it end.
      if (options.view()?.gliding) {
        void lookAgainWhenSettled();
      }
    }
    if (!picked.value) {
      return;
    }

    // The focus goes with the pick: let go, it is where it comes back to.
    current.value = picked.value.key;
    await nextTick();
    hitOf(picked.value.key)?.focus({ preventScroll: true });
    await placeTheCard(picked.value.key);
  };

  /** Where the card floats on a phone, from the top of its frame: unset at its foot. */
  const cardTop = ref<number>();
  watch(pickedNow, async (now) => {
    // The card takes the legend's place: picked, the legend closes, so its
    // button says so and the next tap opens it again.
    if (now) {
      legendOpen.value = false;
      return;
    }
    cardTop.value = undefined;

    // A live change took the picked line, not a let go: its card goes, and
    // Let go with it. The focus would be nowhere: the picture gets it.
    if (picked.value === undefined) {
      return;
    }
    picked.value = undefined;
    await nextTick();
    if (!document.activeElement || document.activeElement === document.body) {
      options.pictureElement()?.focus({ preventScroll: true });
    }
  });

  /** Where the ends of a path are, down the screen; none when it cannot say. */
  const endsDown = (path: SVGElement | undefined): number[] => {
    if (!path || !("getTotalLength" in path)) {
      return [];
    }
    const geometry = path as SVGGeometryElement;
    const matrix = geometry.getScreenCTM();
    if (!matrix) {
      return [];
    }
    return [0, geometry.getTotalLength()].map((along) => {
      const at = geometry.getPointAtLength(along);
      return at.x * matrix.b + at.y * matrix.d + matrix.f;
    });
  };
  /**
   * Where the ends of a line are, down the screen. A line bundled into a
   * trunk ends at its room's port, and goes on along the trunk to its hub:
   * that end counts too.
   */
  const endsOnScreen = (key: string): number[] => {
    const trunk = byKey.value.get(key)?.trunk;
    const trunkHit =
      trunk === undefined
        ? undefined
        : [
            ...(hits.value?.querySelectorAll<SVGElement>(
              "[data-xray-trunk-hit]",
            ) ?? []),
          ].find((hit) => hit.dataset.xrayTrunkHit === trunk);
    return [...endsDown(hitOf(key)), ...endsDown(trunkHit)];
  };

  /**
   * On a phone the card floats over the picture: right under the bars
   * pinned over it, and the picture moves down until both ends of the line
   * are out from under it. See `cardPlacement`. Under the picture, as
   * wider, it covers nothing.
   */
  const placeTheCard = async (key: string) => {
    const frame = place.value?.offsetParent;
    const bars = options.overTop();
    if (!frame || !bars) {
      return;
    }
    // Under the picture, it covers nothing: at its own place.
    if (getComputedStyle(place.value!).position !== "absolute") {
      cardTop.value = undefined;
      return;
    }
    // The bars, not the words under them: those the card may cover.
    const barsBottom = Math.max(
      ...[...bars.querySelectorAll(".xray-float")].map(
        (bar) => bar.getBoundingClientRect().bottom,
      ),
    );
    if (!Number.isFinite(barsBottom)) {
      return;
    }

    const { top } = cardPlacement({ barsBottom, cardHeight: 0, ends: [] });
    cardTop.value = top - frame.getBoundingClientRect().top;
    await nextTick();
    const card = place.value?.querySelector("[data-xray-line-card]");
    if (!(card instanceof HTMLElement)) {
      return;
    }
    const { panDown } = cardPlacement({
      barsBottom,
      cardHeight: card.getBoundingClientRect().height,
      ends: endsOnScreen(key),
    });
    if (panDown > 0) {
      options.panBy(0, panDown);
    }
  };

  // A picked line outlives a resize: a turn to the other side of a phone's
  // width, or a phone's browser bars that come and go, which moves the
  // frame. Its card goes where it floats now, or back. Whether it floats
  // is the card's own style that says, at the width its CSS switches.
  // One placement at a time: two at once would both move the picture.
  let placing = false;
  let again = false;
  const placeAgain = async () => {
    if (placing) {
      again = true;
      return;
    }
    placing = true;
    try {
      do {
        again = false;
        await nextTick();
        const key = pickedNow.value?.key;
        if (key !== undefined) {
          await placeTheCard(key);
        }
      } while (again);
    } finally {
      placing = false;
    }
  };
  // The legend's button is there on a phone only, at the width its CSS
  // (`sm`) switches: wider, an opened legend is just the legend again, and
  // a line pointed at gets its card.
  const phoneWide =
    typeof window.matchMedia === "function"
      ? window.matchMedia("not all and (min-width: 40rem)")
      : undefined;
  const onResize = () => {
    interruptHeading();
    if (legendOpen.value && phoneWide && !phoneWide.matches) {
      legendOpen.value = false;
    }
    if (pickedNow.value) {
      void placeAgain();
    }
    // A narrower window can clip the spot of a pick, picture and transform
    // the same.
    lookAgainNextFrame();
  };
  window.addEventListener("resize", onResize);
  onScopeDispose(() => window.removeEventListener("resize", onResize));

  /**
   * Where a picked line is among the lines under the same spot, if more.
   * On the last one, the next select lets go: see `nextPick`.
   */
  const hereOf = (pick: { index: number; count: number }) =>
    pick.count > 1
      ? t(
          pick.index + 1 === pick.count
            ? "xray.connections.line.here_last"
            : "xray.connections.line.here",
          {
            index: pick.index + 1,
            count: pick.count,
          },
        )
      : undefined;

  /** The one line in front: never a bundle. */
  const single = computed(() => {
    const keys = forward.value;
    if (keys === undefined || keys.size !== 1) {
      return undefined;
    }
    const [key] = keys;
    return byKey.value.get(key!)?.line;
  });

  /** The line the card says in words. */
  const carded = computed(() => {
    const line = single.value;
    if (!line) {
      return undefined;
    }
    const key = line.key;
    // A legend opened on purpose keeps its place against a line only
    // pointed at: its button keeps saying the truth. A pick closes it.
    if (legendOpen.value && pickedNow.value?.key !== key) {
      return undefined;
    }
    return {
      line,
      ...options.sentences(line),
      here: pickedNow.value?.key === key ? hereOf(pickedNow.value) : undefined,
    };
  });

  // The card it heads for went, or says another line: a live change took
  // the line, or the legend took its place.
  watch(() => carded.value?.line.key, interruptHeading, { flush: "sync" });

  /**
   * What a screen reader hears when a line is picked, by any means: what
   * the card says. Said once, in a live region that is always there.
   */
  const said = computed(() => {
    // By the pick alone: a line pointed at for a moment does not take it
    // away, or say it again when the mouse leaves.
    const pick = pickedNow.value;
    const line = pick ? byKey.value.get(pick.key)?.line : undefined;
    if (!pick || !line) {
      return "";
    }
    const words = options.sentences(line);
    return [words.title, ...words.facts, hereOf(pick) ?? ""].join(" ").trim();
  });

  /** A line as a screen reader hears it, with the focus on it. */
  const labelOf = (line: Line) => {
    const words = options.sentences(line);
    return [words.title, ...words.facts].join(" ");
  };

  /**
   * The one line pulled forward, drawn again over everything: heavier, on
   * a halo of the canvas, its trunk with it to the hub. Stepping the rest
   * back is not enough for a short line of dots: this one has to be found.
   * Still in its own look, so the dots and the tube say what they say.
   */
  const emphasised = computed(() => {
    // Also beside an opened legend, which keeps the card away: the line
    // still has to be found.
    const line = single.value;
    const drawn = line ? byKey.value.get(line.key) : undefined;
    if (!line || !drawn) {
      return undefined;
    }
    const trunk = drawn.trunk
      ? options.picture()?.trunks.find((each) => each.key === drawn.trunk)
      : undefined;
    const tube = line.throughHub;
    return {
      line,
      d: trunk ? `${drawn.d} ${trunk.d}` : drawn.d,
      tube,
      width: (tube ? TUBE : widthOf(line.strength)) * EMPHASIS,
      dash: dashOf(line.strength, line.probably, tube),
    };
  });

  /**
   * After a live change took the line with the focus: the line now in its
   * place in the walk, or the last one, and with no line left the picture.
   */
  const nearestTo = (gone: Element) => {
    const index = Number((gone as SVGElement).dataset?.xrayWalk ?? 0);
    const next = walked.value[Math.min(index, walked.value.length - 1)];
    if (!next) {
      return options.pictureElement() ?? null;
    }
    current.value = next.line.key;
    return hitOf(next.line.key);
  };

  return {
    hits,
    place,
    byKey,
    pointedLines,
    focusedLine,
    picked,
    pickedNow,
    forward,
    forwardEnds,
    legendOpen,
    toggleLegend,
    holdHits,
    holdPlace,
    walked,
    tabStop,
    carded,
    said,
    emphasised,
    cardTop,
    point,
    trackOnLine,
    pointAtDevice,
    labelOf,
    letGo,
    escape,
    onLineFocus,
    onLineBlur,
    onLineKeydown,
    onPictureClick,
    nearestTo,
  };
};

export type ConnectionLines<Line extends LineLook = LineLook> = ReturnType<
  typeof useConnectionLines<Line>
>;
