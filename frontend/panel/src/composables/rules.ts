/**
 * Spook's rules, followed live while a page shows them.
 *
 * `spook/rules/subscribe` sends every rule first, and after that every rule
 * that changed: switched here, in another tab, by another administrator, or
 * because what it found changed. A switch goes through `spook/rules/update`,
 * and shows what Home Assistant answers, never what the page hoped for.
 */
import { isNotLoaded } from "@spook/shared/websocket/command";
import {
  ERR_NOT_SET_UP,
  type SpookRule,
} from "@spook/shared/websocket/rules-list";
import {
  isRulesNotLoaded,
  subscribeSpookRules,
} from "@spook/shared/websocket/rules-subscribe";
import { updateSpookRules } from "@spook/shared/websocket/rules-update";
import { computed, onScopeDispose, ref, shallowRef } from "vue";
import { useHass } from "../hass";

/** How long to wait before asking a Spook that is not there (yet) again. */
export const RETRY_AFTER = 5_000;

export type RulesProblem = "not_set_up" | "not_loaded" | "failed";

const codeOf = (error: unknown): unknown =>
  typeof error === "object" && error !== null
    ? (error as { code?: unknown }).code
    : undefined;

// What Home Assistant answers while Spook has not registered its commands
// yet, like right after Home Assistant started. Spook is on its way.
const problemOf = (error: unknown): RulesProblem => {
  if (codeOf(error) === ERR_NOT_SET_UP) {
    return "not_set_up";
  }
  if (isNotLoaded(error) || codeOf(error) === "unknown_command") {
    return "not_loaded";
  }
  return "failed";
};

export const useSpookRules = () => {
  const hass = useHass();
  const rules = shallowRef<ReadonlyMap<string, SpookRule>>(new Map());
  const loaded = ref(false);
  const problem = ref<RulesProblem>();
  // The rules with a switch under way. Their switch waits for the answer.
  const busy = shallowRef<ReadonlySet<string>>(new Set());

  // Counts every event of the subscription, and notes per rule the last
  // one that described it. An answer to a switch can reach the page after
  // an event that is newer than it: Home Assistant sends both in one go,
  // and the event is handled first. What an event said since the switch
  // was asked for wins.
  let eventCount = 0;
  const lastEvent = new Map<string, number>();

  const merge = (changed: SpookRule[], replace = false) => {
    const next = new Map(replace ? [] : rules.value);
    for (const rule of changed) {
      next.set(rule.rule_id, rule);
    }
    rules.value = next;
  };

  const mergeEvent = (changed: SpookRule[], replace: boolean) => {
    eventCount++;
    if (replace) {
      lastEvent.clear();
    }
    for (const rule of changed) {
      lastEvent.set(rule.rule_id, eventCount);
    }
    merge(changed, replace);
  };

  let stopped = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe: Promise<(() => Promise<void>) | undefined> | undefined;
  // Counts up for every subscription, so an event or an answer of an old
  // one that arrives late is recognised and ignored.
  let generation = 0;

  /** Let go of the subscription there is, if any. */
  const drop = () => {
    generation++;
    const ending = unsubscribe;
    unsubscribe = undefined;

    // One Spook ended itself, or one lost with the connection, cannot be
    // ended twice. Home Assistant says so, and that is fine.
    ending
      ?.then((stop) => stop?.())
      .catch(() => {
        // Nothing left to end.
      });
  };

  const retryLater = () => {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      subscribe();
    }, RETRY_AFTER);
  };

  const subscribe = () => {
    if (stopped) {
      return;
    }

    const current = ++generation;
    let first = true;

    unsubscribe = subscribeSpookRules(hass.value, (event) => {
      if (current !== generation) {
        return;
      }

      if (isRulesNotLoaded(event)) {
        // Spook went, and the subscription with it. What the page shows
        // would be switches nobody listens to.
        drop();
        problem.value = "not_loaded";
        retryLater();
        return;
      }

      // The first event holds every rule there is, so it replaces what an
      // earlier subscription left, like one from before Spook reloaded.
      mergeEvent(event.rules, first);
      first = false;
      problem.value = undefined;
      loaded.value = true;
    }).catch((error: unknown) => {
      if (current === generation) {
        unsubscribe = undefined;
        problem.value = problemOf(error);
        if (problem.value !== "failed") {
          retryLater();
        }
      }
      return undefined;
    });
  };

  // The connection is back, after Home Assistant restarted or the network
  // dropped. The subscription went with the old connection, so it starts
  // over, and the first event brings every rule again.
  const reconnected = () => {
    clearTimeout(retryTimer);
    retryTimer = undefined;
    drop();
    subscribe();
  };

  const connection = hass.value.connection;
  connection.addEventListener("ready", reconnected);

  onScopeDispose(() => {
    stopped = true;
    clearTimeout(retryTimer);
    connection.removeEventListener("ready", reconnected);
    drop();
  });

  subscribe();

  /**
   * Switches rules, `true` for on, in one go: all of them, or none. The
   * page shows the answer, and the subscription the rest. Throws when Home
   * Assistant refuses, and the switches stay where they were.
   */
  const setRules = async (switches: Record<string, boolean>): Promise<void> => {
    const ids = Object.keys(switches);
    busy.value = new Set([...busy.value, ...ids]);
    const asked = eventCount;

    try {
      const answer = await updateSpookRules(hass.value, switches);
      merge(
        answer.rules.filter(
          (rule) => (lastEvent.get(rule.rule_id) ?? 0) <= asked,
        ),
      );
    } finally {
      const still = new Set(busy.value);
      for (const id of ids) {
        still.delete(id);
      }
      busy.value = still;
    }
  };

  return {
    loaded,
    problem,
    rules: computed(() => [...rules.value.values()]),
    busy,
    setRules,
  };
};
