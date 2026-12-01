/**
 * What moved Spook's happiness, the way the panel shows it.
 *
 * The backend says what moved and where to. This only turns that into the
 * reasons to read, and into the points of the chart.
 */
import type {
  HappinessCheckMove,
  HappinessMove,
} from "@spook/shared/websocket/happiness-list-moves";

/** One reason a move happened, as a string key under `happiness.timeline.reasons`. */
export interface MoveReason {
  reason: string;
  /** The check it is about, if it is about one. */
  check?: string;
  /** The model version it is about, for a model that changed. */
  version?: number;
  /** For a check that went from one state to another: both. */
  move?: HappinessCheckMove;
  /** For checks folded into one line: how many. */
  count?: number;
}

/**
 * Whether a check only started or stopped applying, and passes. The first
 * automation in a home does that to every automation check at once: one
 * line says it, rather than a dozen "passes" around the one that fails.
 */
const applyingReason = (move: HappinessCheckMove): string | undefined => {
  if (move.from === "nothing_to_look_at" && move.to === "passed") {
    return "now_apply";
  }
  if (move.from === "passed" && move.to === "nothing_to_look_at") {
    return "no_longer_apply";
  }
  return undefined;
};

/** Why a check moved, in a few words, by what it did. */
const checkReason = (move: HappinessCheckMove): string => {
  if (move.from === null) {
    return "added";
  }
  if (move.to === null) {
    return "removed";
  }
  if (move.worse !== undefined && move.from === move.to) {
    return move.worse ? "worse" : "better";
  }
  if (move.to === "off") {
    return "switched_off";
  }
  // Switched on: what it found then is the second half, in the states.
  if (move.from === "off") {
    return "switched_on";
  }
  switch (move.to) {
    case "failed":
    case "passed":
    case "ignored":
    case "could_not_look":
    case "nothing_to_look_at":
      return move.to;
    default:
      // A state of a newer Spook: say what moved, not how.
      return "moved";
  }
};

/**
 * Every reason of a move, the model version first: a new model moves the
 * number in a home where nothing changed, and the checks it added or
 * removed follow from it.
 */
export const reasonsOf = (move: HappinessMove): MoveReason[] => {
  if (move.started) {
    return [{ reason: "started" }];
  }

  const reasons: MoveReason[] = [];
  if (
    move.previous_model_version !== null &&
    move.previous_model_version !== move.model_version
  ) {
    reasons.push({ reason: "model", version: move.model_version });
  }
  const folded = new Map<string, number>();
  for (const checkMove of move.checks) {
    const applying = applyingReason(checkMove);
    if (applying) {
      folded.set(applying, (folded.get(applying) ?? 0) + 1);
      continue;
    }
    reasons.push({
      reason: checkReason(checkMove),
      check: checkMove.check,
      move: checkMove,
    });
  }
  for (const [reason, count] of folded) {
    reasons.push({ reason, count });
  }

  // The number moved and nothing above says why, like a cap that moved
  // with a check that kept failing.
  if (reasons.length === 0) {
    reasons.push({ reason: "number" });
  }
  return reasons;
};

/** How far the number went: up, down, or not at all. */
export const deltaOf = (move: HappinessMove): number | null =>
  move.number === null || move.previous === null
    ? null
    : move.number - move.previous;

/** One point of the chart: the number from this moment on. */
export interface ChartPoint {
  at: number;
  number: number | null;
}

/**
 * The points of a step chart: every move, and the number now at the end,
 * so the line runs up to today. A null number is a gap in the line.
 */
export const chartPoints = (
  moves: HappinessMove[],
  now: Date,
): ChartPoint[] => {
  const points = moves.map((move) => ({
    at: new Date(move.at).getTime(),
    number: move.number,
  }));
  const last = points[points.length - 1];
  if (last && last.at < now.getTime()) {
    points.push({ at: now.getTime(), number: last.number });
  }
  return points;
};

/**
 * The lowest number the chart shows: a round ten under the lowest point,
 * so a home that moves between 88 and 94 does not look like a flat line at
 * the top. Never under 0, and never over 90: the chart needs room to 100.
 */
export const chartFloor = (points: ChartPoint[]): number => {
  const numbers = points
    .map((point) => point.number)
    .filter((number): number is number => number !== null);
  if (numbers.length === 0) {
    return 0;
  }
  const floor = Math.floor((Math.min(...numbers) - 1) / 10) * 10;
  return Math.min(90, Math.max(0, floor));
};

/**
 * The lines of a step chart, as SVG paths in a box of this size. Every
 * stretch without a gap is one path: a number holds until the next move,
 * then steps.
 */
export const stepPaths = (
  points: ChartPoint[],
  width: number,
  height: number,
  floor: number,
): string[] => {
  if (points.length === 0) {
    return [];
  }

  const first = points[0]!.at;
  const span = Math.max(1, points[points.length - 1]!.at - first);
  const x = (at: number) => ((at - first) / span) * width;
  const y = (number: number) =>
    height - ((number - floor) / (100 - floor)) * height;

  const paths: string[] = [];
  let path = "";
  let held: number | null = null;
  for (const point of points) {
    const px = x(point.at).toFixed(1);
    if (held !== null) {
      path += ` H${px}`;
    }
    if (point.number === null) {
      if (path) {
        paths.push(path);
      }
      path = "";
      held = null;
      continue;
    }
    const py = y(point.number).toFixed(1);
    path += path ? ` V${py}` : `M${px} ${py}`;
    held = point.number;
  }
  if (path) {
    paths.push(path);
  }
  return paths;
};
