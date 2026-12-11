/**
 * The repair a page of X-ray was opened from, by "Show in X-ray" on
 * Spook's Repairs page: `?repair=<domain>.<issue_id>` in the address, so a
 * reload keeps it.
 *
 * Read against what Problems says, followed live: a repair that is fixed
 * or ignored meanwhile is not open anymore, and then there is no repair to
 * have come from. A page that has Problems' answer already hands it in;
 * another asks for the whole home, and only while the address names one.
 * The address can gain it or lose it on a page that stays open, like going
 * back and forward, so the ask starts and stops with it.
 */
import type {
  XrayProblemRepair,
  XrayProblems,
} from "@spook/shared/websocket/xray-problems";
import { computed, type Ref } from "vue";
import { useRoute, type LocationQuery } from "vue-router";
import { VIEW, viewOf, type FindingsView } from "../findings";
import { useXrayProblemsWhile } from "./xray-problems";

/** The query key that carries it. Forever, once shipped. */
export const FROM_REPAIR = "repair";

/**
 * The view of Findings the repair was opened from, when not the default:
 * the way back lands there again. Its own key, as X-ray has a `view` of
 * its own. Forever, once shipped.
 */
export const FROM_VIEW = "repair_view";

/** The way into X-ray from Findings, in the view it was opened from. */
export const withFromView = (
  path: string | undefined,
  view: FindingsView,
): string | undefined =>
  path === undefined || view === "thing"
    ? path
    : `${path}&${FROM_VIEW}=${encodeURIComponent(view)}`;

/**
 * The repair a page was opened from, and the view of Findings it came
 * from, for a way to another page of X-ray that keeps the way back.
 */
export const fromRepairQuery = (query: LocationQuery): Record<string, string> =>
  Object.fromEntries(
    [FROM_REPAIR, FROM_VIEW]
      .map((key) => [key, query[key]] as const)
      .filter(
        (entry): entry is readonly [string, string] =>
          typeof entry[1] === "string",
      ),
  );

/** The query of the way back to Findings: the repair, and the view. */
export const backQuery = (
  key: string,
  query: LocationQuery,
): Record<string, string> => {
  const view = viewOf(query[FROM_VIEW]);
  return view === "thing"
    ? { [FROM_REPAIR]: key }
    : { [VIEW]: view, [FROM_REPAIR]: key };
};

/** The key Problems gives a repair: its integration and its issue ID. */
export const repairKey = (issue: { domain: string; issue_id: string }) =>
  `${issue.domain}.${issue.issue_id}`;

/** An automation or a script has a page of its own: what it does, drawn. */
const PLACE_OWNER = /^(automation|script)\.[a-z0-9_]+$/u;

/**
 * Where "Show in X-ray" leads for a repair, or nothing when X-ray has no
 * page that shows it: not in the house, and not an automation or a script.
 *
 * - An automation or a script: its own page, even when Problems placed the
 *   repair nowhere. What it names that is gone is said there.
 * - One device, and no floor: that device, under Problems.
 * - One room: that room, under Problems.
 * - One floor, and no room: that floor under Problems, repairs only.
 * - More rooms, more floors, or a floor and a room: the whole home under
 *   Problems, repairs only. Which floor a room is on is the overview's,
 *   and this has none.
 */
export const xrayPathFor = (
  key: string,
  repair: XrayProblemRepair,
): string | undefined => {
  const from = `${FROM_REPAIR}=${encodeURIComponent(key)}`;
  const owner = repair.owner?.kind === "entity" ? repair.owner.id : undefined;

  if (owner && PLACE_OWNER.test(owner)) {
    return `/xray/place/${encodeURIComponent(owner)}?${from}`;
  }

  // A part with no room is not a second room: one device still opens it.
  const [device] = repair.devices;
  const rooms = repair.areas.filter((area) => area !== null);
  if (
    device &&
    repair.devices.length === 1 &&
    rooms.length <= 1 &&
    repair.floors.length === 0
  ) {
    return `/xray/device/${encodeURIComponent(device)}?lens=problems&${from}`;
  }

  // No room yet is no room to open: it goes with the whole home below.
  const [area] = repair.areas;
  if (area && repair.areas.length === 1 && repair.floors.length === 0) {
    return `/xray/area/${encodeURIComponent(area)}?lens=problems&${from}`;
  }
  const [floor] = repair.floors;
  if (floor && repair.floors.length === 1 && repair.areas.length === 0) {
    return `/xray/floor/${encodeURIComponent(floor)}?lens=problems&view=picture&filter=repairs&${from}`;
  }
  if (repair.areas.length > 0 || repair.floors.length > 0) {
    return `/xray?lens=problems&view=picture&filter=repairs&${from}`;
  }
  return undefined;
};

export const useFromRepair = (
  answer?: Ref<XrayProblems | null | undefined>,
  /**
   * When the answer handed in cannot say the repair, like the answer of a
   * room that is gone since or could not be read: then it asks the whole
   * home itself, so the way back to the repair stays.
   */
  answerCannotSay?: () => boolean,
) => {
  const route = useRoute();
  const key = computed(() => {
    const asked = route.query[FROM_REPAIR];
    return typeof asked === "string" && asked.includes(".") ? asked : null;
  });

  // Its own ask can fail, and then says so: a page that hands in its
  // answer says that answer's failure itself.
  const ownAsk = () => !answer || (answerCannotSay?.() ?? false);
  const own =
    answer && !answerCannotSay
      ? undefined
      : useXrayProblemsWhile(() => key.value !== null && ownAsk());
  const problems = computed(() =>
    ownAsk() ? own?.problems.value : answer?.value,
  );

  const repair = computed((): XrayProblemRepair | undefined =>
    key.value === null ? undefined : problems.value?.repairs[key.value],
  );
  const failed = computed(
    () => key.value !== null && ownAsk() && own?.problem.value === "failed",
  );
  const retrying = computed(() => own?.retrying.value ?? false);
  const retry = () => own?.retry();
  return { key, repair, failed, retrying, retry };
};
