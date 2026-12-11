/**
 * What wants a look, followed live while the Problems lens shows it. Only
 * then: Rooms never asks for it.
 *
 * Asks `spook/xray/problems` again on a tick that says `problems` (a repair
 * came, went or was ignored), `states` (a device went or came back, a
 * battery changed) or `usages` (an automation was edited, and the repair
 * about it may sit in another room now). And on a tick that names a room
 * on screen, when the registries say so: a device moved in or out. A tick
 * of only the links or the energy names rooms too, and changes nothing
 * here. See `xray-follow.ts`.
 *
 * The titles of the repairs come from Home Assistant's own translations,
 * the way its repairs page says them. They are loaded with every answer,
 * for the integrations it names, before it is shown.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { loadIssueTranslations } from "@spook/shared/repairs";
import { isNotFound } from "@spook/shared/websocket/command";
import {
  xrayProblems,
  type XrayProblems,
  type XrayProblemsScope,
} from "@spook/shared/websocket/xray-problems";
import type { XrayTick } from "@spook/shared/websocket/xray-subscribe";
import {
  effectScope,
  getCurrentInstance,
  onScopeDispose,
  ref,
  shallowRef,
  watch,
  type EffectScope,
} from "vue";
import type { RulesProblem } from "./rules";
import { useXrayFollow } from "./xray-follow";

/** What a tick says changed that changes what wants a look, anywhere. */
const PROBLEMS_CHANGE = new Set(["problems", "states", "usages"]);

/** What a tick says changed that moves a device in or out of a room. */
const ROOMS_CHANGE = new Set(["floors", "areas", "devices", "entities"]);

/**
 * Whether a tick changes what the lens shows: the whole home, or one room
 * (null for no room yet).
 */
export const problemsMatter = (tick: XrayTick, room?: string | null): boolean =>
  tick.changed.some((what) => PROBLEMS_CHANGE.has(what)) ||
  (tick.changed.some((what) => ROOMS_CHANGE.has(what)) &&
    (room === undefined
      ? tick.areas.length > 0
      : tick.areas.some((area) => area === room)));

/** The answer, and with it the titles of its repairs loaded. */
const askProblems = async (
  hass: HomeAssistant,
  scope: XrayProblemsScope,
): Promise<XrayProblems> => {
  const problems = await xrayProblems(hass, scope);
  const domains = [
    ...new Set(Object.values(problems.repairs).map((repair) => repair.domain)),
  ];
  if (domains.length > 0) {
    await loadIssueTranslations(hass, domains);
  }
  return problems;
};

/** The whole home. */
export const useXrayProblems = () => {
  const { answer, problem, retrying, retry } = useXrayFollow(
    (hass) => askProblems(hass, {}),
    (tick) => problemsMatter(tick),
  );
  return { problems: answer, problem, retrying, retry };
};

/**
 * One room, null for no room yet. A room that is gone answers undefined:
 * the room page already says so.
 */
export const useXrayRoomProblems = (areaId: string | null) => {
  const { answer, problem, retrying, retry } = useXrayFollow(
    async (hass) => {
      try {
        return await askProblems(hass, { area_id: areaId });
      } catch (error) {
        if (isNotFound(error)) {
          return null;
        }
        throw error;
      }
    },
    (tick) => problemsMatter(tick, areaId),
  );
  return { problems: answer, problem, retrying, retry };
};

/**
 * One floor: its rooms, and the repairs on the floor itself. A floor that
 * is gone answers null: the floor page says so.
 */
export const useXrayFloorProblems = (floorId: string) => {
  const { answer, problem, retrying, retry } = useXrayFollow(
    async (hass) => {
      try {
        return await askProblems(hass, { floor_id: floorId });
      } catch (error) {
        if (isNotFound(error)) {
          return null;
        }
        throw error;
      }
    },
    // Any room named asks again: a room can move onto this floor, or off it.
    // So does a floor made or removed, naming no room: this floor may be
    // the one made again, or gone.
    (tick) => problemsMatter(tick) || tick.changed.includes("floors"),
  );
  return { problems: answer, problem, retrying, retry };
};

/**
 * The whole home, followed only while `wanted` says so: a page that stays
 * open while its lens or its address changes asks when it needs to, and
 * stops when it no longer does. Started in a scope of its own, which ends
 * with it, or with the page.
 */
export const useXrayProblemsWhile = (wanted: () => boolean) => {
  const problems = shallowRef<XrayProblems | null>();
  const problem = ref<RulesProblem>();
  const retrying = ref(false);
  let retryNow = () => {
    // Nothing followed, nothing to try again.
  };

  // What the page was given, like `hass`, is the app's: a scope started
  // later, outside of setup, reads it through the app.
  const app = getCurrentInstance()?.appContext.app;
  let scope: EffectScope | undefined;

  const stop = () => {
    scope?.stop();
    scope = undefined;
    problems.value = undefined;
    problem.value = undefined;
    retrying.value = false;
  };

  watch(
    wanted,
    (now) => {
      if (!now) {
        stop();
        return;
      }
      if (scope !== undefined) {
        return;
      }

      const started = effectScope(true);
      scope = started;
      const follow = () => started.run(() => useXrayProblems());
      const followed = app ? app.runWithContext(follow) : follow();
      if (!followed) {
        return;
      }

      retryNow = followed.retry;
      started.run(() =>
        watch(
          [followed.problems, followed.problem, followed.retrying],
          ([answered, why, busy]) => {
            problems.value = answered;
            problem.value = why;
            retrying.value = busy;
          },
          { immediate: true },
        ),
      );
    },
    { immediate: true },
  );
  onScopeDispose(stop);

  return { problems, problem, retrying, retry: () => retryNow() };
};
