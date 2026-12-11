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
  hitOrder,
  linesOf,
  nextPick,
  TUBE,
  walkOrder,
  widthOf,
  type LineLook,
  type LinePicture,
  type Stroke,
} from "../xray-connections-drawing";
import type { Translate } from "./strings";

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
   * picked at: `under`, topmost first, the trunks there with the lines each
   * carried then, by key, and the hits there as they stacked then.
   */
  const picked = ref<{
    key: string;
    index: number;
    count: number;
    under?: readonly string[];
    trunks?: Readonly<Record<string, readonly string[]>>;
    stack?: readonly string[];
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
   * before the tap lands. A tap picks instead.
   */
  const point = (event: PointerEvent, keys: string[] | undefined) => {
    if (event.pointerType !== "touch") {
      pointedLines.value = keys;
    }
  };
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
  /** Each hit of a line or a trunk, by its own key. */
  const hitKey = (stroke: Stroke<Line>) =>
    stroke.kind === "line"
      ? `line:${stroke.placed.line.key}`
      : `trunk:${stroke.trunk.key}`;
  /** These hits as they stack now, the lowest first. */
  const stackOf = (hits: readonly string[]): string[] => {
    const at = new Map(
      hitOrder(options.picture() ?? { lines: [], trunks: [] }).map(
        (stroke, index) => [hitKey(stroke), index],
      ),
    );
    return [...hits].sort(
      (one, other) => (at.get(one) ?? -1) - (at.get(other) ?? -1),
    );
  };
  const linesUnder = (
    event: MouseEvent,
  ): {
    keys: string[];
    trunks: Record<string, string[]>;
    stack: string[];
  } => {
    const root = (event.currentTarget as Element).getRootNode() as
      Document | ShadowRoot;
    const keys: string[] = [];
    const trunks: Record<string, string[]> = {};
    const hits: string[] = [];
    // Not every browser finds what is under a point: then nothing is.
    const under = root.elementsFromPoint?.(event.clientX, event.clientY) ?? [];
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
      if (data.xrayTrunkHit) {
        trunks[hit] = [...members];
      }
      hits.push(data.xrayTrunkHit ? `trunk:${hit}` : `line:${hit}`);
      for (const key of members) {
        if (!keys.includes(key)) {
          keys.push(key);
        }
      }
    }
    return { keys, trunks, stack: stackOf(hits) };
  };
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
      const { keys: under, trunks, stack } = linesUnder(event);
      if (under.length === 0) {
        picked.value = undefined;
        return;
      }
      const next = nextPick(under, pickedNow.value?.key);
      picked.value = next && { ...next, under, trunks, stack };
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
    if (legendOpen.value && phoneWide && !phoneWide.matches) {
      legendOpen.value = false;
    }
    if (pickedNow.value) {
      void placeAgain();
    }
  };
  window.addEventListener("resize", onResize);
  onScopeDispose(() => window.removeEventListener("resize", onResize));

  /**
   * Where a picked line is among the lines under the same spot, if more.
   * Only while that spot is still what it was: a live change that took a
   * line, or moved one off a trunk there, like a device to another room
   * that keeps its hub, makes the count, and the next select it promises,
   * untrue. On the last one, the next select lets go: see `nextPick`.
   */
  const stillUnder = (pick: {
    under?: readonly string[];
    trunks?: Readonly<Record<string, readonly string[]>>;
    stack?: readonly string[];
  }): boolean => {
    if (!(pick.under ?? []).every((key) => lineKeys.value.has(key))) {
      return false;
    }

    const drawn = options.picture()?.trunks ?? [];
    const sameTrunks = Object.entries(pick.trunks ?? {}).every(
      ([key, lines]) => {
        const now = drawn.find((trunk) => trunk.key === key)?.lines ?? [];
        return (
          now.length === lines.length &&
          lines.every((line) => now.includes(line))
        );
      },
    );
    // A line that went weak lifts its hit: the next select would find
    // another first than the count says.
    const stack = pick.stack ?? [];
    return (
      sameTrunks && stackOf(stack).every((hit, index) => hit === stack[index])
    );
  };
  const hereOf = (pick: {
    index: number;
    count: number;
    under?: readonly string[];
    trunks?: Readonly<Record<string, readonly string[]>>;
    stack?: readonly string[];
  }) =>
    pick.count > 1 && stillUnder(pick)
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
