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
import {
  computed,
  effectScope,
  getCurrentInstance,
  onScopeDispose,
  shallowRef,
  watch,
  type EffectScope,
  type Ref,
} from "vue";
import { useRoute } from "vue-router";
import { useXrayProblems } from "./xray-problems";

/** The query key that carries it. Forever, once shipped. */
export const FROM_REPAIR = "repair";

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
 * - One device: that device, under Problems.
 * - One room: that room, under Problems.
 * - More rooms, or a floor: the whole home under Problems, repairs only.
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

  const [device] = repair.devices;
  if (device && repair.devices.length === 1 && repair.areas.length <= 1) {
    return `/xray/device/${encodeURIComponent(device)}?lens=problems&${from}`;
  }

  // No room yet is no room to open: it goes with the whole home below.
  const [area] = repair.areas;
  if (area && repair.areas.length === 1 && repair.floors.length === 0) {
    return `/xray/area/${encodeURIComponent(area)}?lens=problems&${from}`;
  }
  if (repair.areas.length > 0 || repair.floors.length > 0) {
    return `/xray?lens=problems&view=picture&filter=repairs&${from}`;
  }
  return undefined;
};

export const useFromRepair = (
  answer?: Ref<XrayProblems | null | undefined>,
) => {
  const route = useRoute();
  const key = computed(() => {
    const asked = route.query[FROM_REPAIR];
    return typeof asked === "string" && asked.includes(".") ? asked : null;
  });

  const problems = answer ?? useProblemsWhile(() => key.value !== null);

  const repair = computed((): XrayProblemRepair | undefined =>
    key.value === null ? undefined : problems.value?.repairs[key.value],
  );
  return { key, repair };
};

/**
 * The whole home's problems, followed only while `wanted` says so. Started
 * in its own scope, which ends when it is no longer wanted or the page goes.
 */
const useProblemsWhile = (wanted: () => boolean) => {
  const problems = shallowRef<XrayProblems | null>();
  // What the page was given, like `hass`, is the app's: a scope started
  // later, outside of setup, reads it through the app.
  const app = getCurrentInstance()?.appContext.app;
  let scope: EffectScope | undefined;

  const stop = () => {
    scope?.stop();
    scope = undefined;
    problems.value = undefined;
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
      const followed = () => started.run(() => useXrayProblems().problems);
      const asked = app ? app.runWithContext(followed) : followed();
      started.run(() =>
        watch(
          () => asked?.value,
          (answered) => {
            problems.value = answered;
          },
          { immediate: true },
        ),
      );
    },
    { immediate: true },
  );
  onScopeDispose(stop);

  return problems;
};
