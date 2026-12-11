<script setup lang="ts" generic="Line extends LineLook">
/**
 * Every line of Connections, drawn, and where each is hit: the same on the
 * whole home, a floor and a room. All at full strength, in the order of
 * `strokesOf`: what is wrong on top. What steps back is drawn first,
 * faint. A line to a hub is a tube, cut hollow by a mask, and what its
 * network says of it is a shape at its device end. The one line pulled
 * forward is drawn again over all, heavier, on a halo of the canvas.
 *
 * The page says which lines step back; what is pointed at, walked to and
 * picked is `useConnectionLines`'s.
 */
import { computed, useId } from "vue";
import { useKeptFocus } from "../../composables/kept-focus";
import type { ConnectionLines } from "../../composables/xray-connection-lines";
import { useStrings } from "../../composables/strings";
import {
  dashOf,
  EMPHASIS,
  EMPHASIS_HALO,
  HALO,
  isTube,
  STATUS_SHAPES,
  hitOrder,
  strokesOf,
  TUBE,
  TUBE_CORE,
  widthOf,
  type DrawnLine,
  type LineLook,
  type LinePicture,
  type Stroke,
} from "../../xray-connections-drawing";

const props = defineProps<{
  picture: LinePicture<Line>;
  width: number;
  height: number;
  lines: ConnectionLines<Line>;
  /** Whether a line steps back: another network is chosen, or another line. */
  stepsBack: (line: Line) => boolean;
  /**
   * Whether these lines are the rest of a network whose weak links show:
   * grey, still in view, not faint.
   */
  weakRest?: (lines: Line[]) => boolean;
  /** The device a line starts at, for the page to find it by. */
  fromOf?: (line: Line) => string | undefined;
}>();
const t = useStrings();

const membersOf = (stroke: Stroke<Line>): Line[] =>
  stroke.kind === "line"
    ? [stroke.placed.line]
    : stroke.trunk.lines
        .map((key) => props.lines.byKey.value.get(key)?.line)
        .filter((line) => line !== undefined);
/**
 * The line with the keyboard's focus never steps back: a mouse that points
 * at another line pulls that one forward, and the focus stays in view.
 */
const stepsBackNow = (line: Line) =>
  props.stepsBack(line) && line.key !== props.lines.focusedLine.value;
// A trunk steps back only when every line on it does.
const steppedBack = (stroke: Stroke<Line>) =>
  membersOf(stroke).every((line) => stepsBackNow(line));
const isWeakRest = (stroke: Stroke<Line>) =>
  props.weakRest?.(membersOf(stroke)) ?? false;

/**
 * Drawn in two bands: what steps back, then the rest, each in its order.
 * In a band, the tubes of a rank go together, cut hollow by one mask.
 */
const groupsOf = (band: Stroke<Line>[], name: string) =>
  [0, 1, 2, 3].flatMap((rank) => {
    const inRank = band.filter((stroke) => stroke.rank === rank);
    return [
      {
        key: `${name}-${rank}`,
        tubes: false,
        strokes: inRank.filter((stroke) => !isTube(stroke)),
      },
      {
        key: `${name}-${rank}-tubes`,
        tubes: true,
        strokes: inRank.filter((stroke) => isTube(stroke)),
      },
    ].filter((group) => group.strokes.length > 0);
  });
// The rest of a network whose weak links show goes grey, not faint.
const faint = (stroke: Stroke<Line>) =>
  steppedBack(stroke) && !isWeakRest(stroke);
const bands = computed(() => {
  const strokes = strokesOf(props.picture);
  const back = strokes.filter((stroke) => faint(stroke));
  const front = strokes.filter((stroke) => !faint(stroke));
  return [
    { key: "back", back: true, groups: groupsOf(back, "back") },
    { key: "front", back: false, groups: groupsOf(front, "front") },
  ];
});
/**
 * The hits stack the way the lines are drawn at rest: where two lines
 * cross, a pointer finds the one on top of the picture first. Not by the
 * bands: a line that steps back on a hover would move its hit, and a hit
 * that moves loses the focus. The keyboard walks its own order, see
 * `walkAt`.
 */
const hitsInOrder = computed(() => hitOrder(props.picture));
const walkAt = computed(
  () =>
    new Map(
      props.lines.walked.value.map((placed, index) => [placed.line.key, index]),
    ),
);
const strokeKey = (stroke: Stroke<Line>) =>
  stroke.kind === "line" ? stroke.placed.line.key : `trunk:${stroke.trunk.key}`;
const strokeD = (stroke: Stroke<Line>) =>
  stroke.kind === "line" ? stroke.placed.d : stroke.trunk.d;
// A trunk is a tube of its network, and says nothing else.
const strokeLine = (stroke: Stroke<Line>) =>
  stroke.kind === "line" ? stroke.placed.line : undefined;
const strokeWay = (stroke: Stroke<Line>) =>
  stroke.kind === "line" ? stroke.placed.line.protocol : stroke.trunk.protocol;

// The ids of the masks that cut the tubes hollow: one page may show two.
const maskId = useId();
/** Past the picture on every side: a mask covers what a line reaches. */
const AROUND = 40;

const statusMarks = computed(() =>
  props.picture.lines.filter(
    (placed) =>
      placed.line.status !== undefined &&
      STATUS_SHAPES[placed.line.status] !== undefined,
  ),
);
// Only the arrowhead turns along the line: a cross and a triangle stand
// upright, the way a warning reads.
const statusAt = (placed: DrawnLine<Line>) =>
  `translate(${placed.end.x.toFixed(1)} ${placed.end.y.toFixed(1)})` +
  (placed.line.status === "one_way"
    ? ` rotate(${placed.end.angle.toFixed(0)})`
    : "");

const isForward = (line: Line | undefined) =>
  line !== undefined && props.lines.forward.value?.has(line.key)
    ? ""
    : undefined;

// A line with the focus that goes with a live change hands it on: see
// `nearestTo`. A focus anywhere else stays where it is.
const hitsElement = computed(() => props.lines.hits.value);
useKeptFocus(hitsElement, (gone) => props.lines.nearestTo(gone));
</script>

<template>
  <svg
    class="pointer-events-none absolute inset-0 overflow-visible"
    :width="width"
    :height="height"
    aria-hidden="true"
    data-xray-lines
  >
    <!-- Cuts a tube hollow: everything shows but its core. -->
    <defs>
      <template v-for="band in bands" :key="band.key">
        <mask
          v-for="group in band.groups.filter((each) => each.tubes)"
          :id="`${maskId}-${group.key}`"
          :key="group.key"
          maskUnits="userSpaceOnUse"
          :x="-AROUND"
          :y="-AROUND"
          :width="width + 2 * AROUND"
          :height="height + 2 * AROUND"
        >
          <rect
            :x="-AROUND"
            :y="-AROUND"
            :width="width + 2 * AROUND"
            :height="height + 2 * AROUND"
            fill="white"
          />
          <path
            v-for="stroke in group.strokes"
            :key="strokeKey(stroke)"
            :d="strokeD(stroke)"
            fill="none"
            stroke="black"
            :stroke-width="TUBE_CORE"
          />
        </mask>
      </template>
    </defs>
    <g
      v-for="band in bands"
      :key="band.key"
      :opacity="band.back ? 0.16 : undefined"
      :data-xray-band="band.key"
    >
      <g
        v-for="group in band.groups"
        :key="group.key"
        :mask="group.tubes ? `url(#${maskId}-${group.key})` : undefined"
      >
        <g
          v-for="stroke in group.strokes"
          :key="strokeKey(stroke)"
          data-xray-stroke
          :data-way="strokeWay(stroke)"
          :data-xray-line="strokeLine(stroke)?.key"
          :data-xray-trunk="
            stroke.kind === 'trunk' ? stroke.trunk.key : undefined
          "
          :data-from="
            strokeLine(stroke) ? fromOf?.(strokeLine(stroke)!) : undefined
          "
          :data-rank="stroke.rank"
          :data-stepped-back="band.back || undefined"
          :data-weak-rest="isWeakRest(stroke) || undefined"
          :data-forward="isForward(strokeLine(stroke))"
        >
          <path
            v-if="strokeLine(stroke)?.backbone"
            class="xray-backbone-halo"
            :d="strokeD(stroke)"
            :stroke-width="widthOf(strokeLine(stroke)!.strength) + HALO"
          />
          <path
            class="xray-backbone"
            :d="strokeD(stroke)"
            :data-tube="isTube(stroke) || undefined"
            :data-strength="strokeLine(stroke)?.strength ?? 'unknown'"
            :stroke-width="
              isTube(stroke) ? TUBE : widthOf(strokeLine(stroke)!.strength)
            "
            :stroke-dasharray="
              strokeLine(stroke)
                ? dashOf(
                    strokeLine(stroke)!.strength,
                    strokeLine(stroke)!.probably,
                    isTube(stroke),
                  )
                : undefined
            "
          />
        </g>
      </g>
    </g>

    <g
      v-if="lines.emphasised.value"
      :data-way="lines.emphasised.value.line.protocol"
      :data-xray-emphasis="lines.emphasised.value.line.key"
    >
      <mask
        v-if="lines.emphasised.value.tube"
        :id="`${maskId}-emphasis`"
        maskUnits="userSpaceOnUse"
        :x="-AROUND"
        :y="-AROUND"
        :width="width + 2 * AROUND"
        :height="height + 2 * AROUND"
      >
        <rect
          :x="-AROUND"
          :y="-AROUND"
          :width="width + 2 * AROUND"
          :height="height + 2 * AROUND"
          fill="white"
        />
        <path
          :d="lines.emphasised.value.d"
          fill="none"
          stroke="black"
          :stroke-width="TUBE_CORE * EMPHASIS"
        />
      </mask>
      <path
        class="xray-emphasis-halo"
        :d="lines.emphasised.value.d"
        :stroke-width="lines.emphasised.value.width + EMPHASIS_HALO"
      />
      <path
        class="xray-backbone"
        :d="lines.emphasised.value.d"
        :data-tube="lines.emphasised.value.tube || undefined"
        :data-strength="lines.emphasised.value.line.strength ?? 'unknown'"
        :stroke-width="lines.emphasised.value.width"
        :stroke-dasharray="lines.emphasised.value.dash"
        :mask="
          lines.emphasised.value.tube ? `url(#${maskId}-emphasis)` : undefined
        "
      />
    </g>

    <!-- What its network says of a line to a hub, at the device end. -->
    <g
      v-for="placed in statusMarks"
      :key="`status:${placed.line.key}`"
      class="xray-status"
      :data-status="placed.line.status"
      :opacity="stepsBackNow(placed.line) ? 0.16 : undefined"
      :transform="statusAt(placed)"
      :data-xray-status="placed.line.key"
    >
      <path :d="STATUS_SHAPES[placed.line.status!]" />
    </g>
  </svg>

  <!--
    Every line, one tab stop for all: the arrow keys go from line to line.
    Wide enough to hit with a finger, and invisible: what is drawn is
    above. A press focuses a line too, and only the keyboard's focus
    shows: a select picks it.
  -->
  <div
    :ref="lines.holdHits"
    class="pointer-events-none absolute inset-0"
    data-xray-hits
  >
    <svg
      class="absolute inset-0 overflow-visible"
      :width="width"
      :height="height"
      role="group"
      :aria-label="t('xray.connections.line.group')"
    >
      <template v-for="stroke in hitsInOrder" :key="strokeKey(stroke)">
        <path
          v-if="stroke.kind === 'trunk'"
          class="xray-line-hit"
          :d="stroke.trunk.d"
          :data-xray-trunk-hit="stroke.trunk.key"
          aria-hidden="true"
          @pointerenter="lines.point($event, stroke.trunk.lines)"
          @pointermove="lines.trackOnLine($event)"
          @pointerleave="lines.point($event, undefined)"
        />
        <path
          v-else
          class="xray-line-hit"
          :d="stroke.placed.d"
          role="button"
          :tabindex="stroke.placed.line.key === lines.tabStop.value ? 0 : -1"
          :aria-label="lines.labelOf(stroke.placed.line)"
          :aria-pressed="lines.pickedNow.value?.key === stroke.placed.line.key"
          :data-xray-line-hit="stroke.placed.line.key"
          :data-xray-walk="walkAt.get(stroke.placed.line.key)"
          data-xray-reveal-spot
          @pointerenter="lines.point($event, [stroke.placed.line.key])"
          @pointermove="lines.trackOnLine($event)"
          @pointerleave="lines.point($event, undefined)"
          @focus="lines.onLineFocus($event, stroke.placed.line.key)"
          @blur="lines.onLineBlur()"
          @keydown="lines.onLineKeydown($event, stroke.placed.line.key)"
        />
      </template>
    </svg>
  </div>
</template>
