/**
 * Spook's rules, followed live while a page shows them.
 *
 * `spook/rules/subscribe` sends every rule first, and after that every rule
 * that changed: switched here, in another tab, by another administrator, or
 * because what it found changed. A switch goes through `spook/rules/update`,
 * and shows what Home Assistant answers, never what the page hoped for.
 *
 * A look goes through `spook/rules/inspect`. The backend waits a moment
 * before it starts one, so the rules asked count as looking from the press
 * on, until the subscription says they started, or that they are done.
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
import { inspectSpookRules } from "@spook/shared/websocket/rules-inspect";
import { updateSpookRules } from "@spook/shared/websocket/rules-update";
import { computed, onScopeDispose, ref, shallowRef } from "vue";
import { useHass } from "../hass";
import { followRound, waitsForFirstLook, type LookRound } from "../rule-health";

/** How long to wait before asking a Spook that is not there (yet) again. */
export const RETRY_AFTER = 5_000;

/**
 * How long a rule asked for a look counts as looking without the
 * subscription saying so. The backend starts a look a few seconds after the
 * ask. A rule that still waits for its first look after a start lets the
 * ask go, and would otherwise look busy forever.
 */
export const ASKED_FOR = 15_000;

/** A look asked for that has not started yet. */
interface AskedLook {
  /** When the last look before the ask ended, if it ever looked. */
  finished: string | undefined;
  /** Which ask of this page it was, counting up. */
  ask: number;
}

export type RulesProblem = "not_set_up" | "not_loaded" | "failed";

const codeOf = (error: unknown): unknown =>
  typeof error === "object" && error !== null
    ? (error as { code?: unknown }).code
    : undefined;

/**
 * Why a command of the rules, or one set up with them like the exclusions,
 * failed. `unknown_command` is what Home Assistant answers while Spook has
 * not registered its commands yet, like right after Home Assistant started:
 * Spook is on its way.
 */
export const problemOf = (error: unknown): RulesProblem => {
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
  // The rules asked for a look that has not started yet, with when their
  // last look ended at the time of asking: a look done in one go, before
  // the subscription ever said it started, changes that. And which ask it
  // was, so what an older ask leaves behind never undoes a newer one.
  const asked = shallowRef<ReadonlyMap<string, AskedLook>>(new Map());
  const round = shallowRef<LookRound>();
  const askTimers = new Set<ReturnType<typeof setTimeout>>();
  let askCount = 0;

  const setAsked = (next: Map<string, AskedLook>) => {
    asked.value = next;
    round.value = followRound(
      round.value,
      [...rules.value.values()],
      new Set(next.keys()),
    );
  };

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

    // Every rule anew, like after Spook reloaded: a scan from before counts
    // rules that may be gone. What still looks starts one of its own.
    if (replace) {
      round.value = undefined;
    }

    // The look of a rule asked for started, is done, or will not come.
    const stillAsked = new Map(asked.value);
    for (const [ruleId, { finished }] of asked.value) {
      const rule = next.get(ruleId);
      if (
        !rule ||
        rule.looking ||
        rule.state !== "set_up" ||
        rule.last_look?.finished !== finished
      ) {
        stillAsked.delete(ruleId);
      }
    }
    setAsked(stillAsked);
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
    for (const timer of askTimers) {
      clearTimeout(timer);
    }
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

  /**
   * Has these rules look again now, or every rule that runs without any.
   * Throws when Home Assistant refuses, and nothing is asked.
   */
  const inspect = async (ruleIds?: string[]): Promise<void> => {
    // A rule that waits for its first look lets the ask go: it does not
    // count as asked, and the page says it has not looked yet. One that
    // looks right now already shows it. Whether the backend looks once more
    // after that look, its answer does not say, so the page does not guess.
    const wanted = (ruleIds ?? [...rules.value.keys()]).filter((ruleId) => {
      const rule = rules.value.get(ruleId);
      return (
        rule?.state === "set_up" && !rule.looking && !waitsForFirstLook(rule)
      );
    });

    // The rules that already look are part of what was asked for, even
    // with nothing left to ask of them: the scan follows their looks.
    if (!round.value) {
      const looking = [...rules.value.values()].filter(
        (rule) => rule.looking && rule.state === "set_up",
      );
      if (looking.length > 0) {
        round.value = {
          rules: new Set(looking.map((rule) => rule.rule_id)),
          done: new Set(),
        };
      }
    }

    const ask = ++askCount;
    const next = new Map(asked.value);
    for (const ruleId of wanted) {
      // Asked already, and still waiting: that ask stays its owner, so this
      // one failing, or running out, leaves it be.
      if (next.has(ruleId)) {
        continue;
      }
      next.set(ruleId, {
        finished: rules.value.get(ruleId)?.last_look?.finished,
        ask,
      });
    }
    setAsked(next);

    // Only what this ask is still waiting for: a rule asked again since
    // waits for the newer ask.
    const forget = (forgotten: Iterable<string>) => {
      const still = new Map(asked.value);
      for (const ruleId of forgotten) {
        if (still.get(ruleId)?.ask === ask) {
          still.delete(ruleId);
        }
      }
      setAsked(still);
    };

    let answer;
    try {
      answer = await inspectSpookRules(hass.value, ruleIds);
    } catch (error) {
      forget(wanted);
      throw error;
    }

    // What the backend asked is what counts: a rule that stopped running in
    // the meantime was not.
    const askedNow = new Set(answer.rules);
    forget(wanted.filter((ruleId) => !askedNow.has(ruleId)));

    const timer = setTimeout(() => {
      askTimers.delete(timer);
      forget(answer.rules);
    }, ASKED_FOR);
    askTimers.add(timer);
  };

  return {
    loaded,
    problem,
    rules: computed(() => [...rules.value.values()]),
    busy,
    setRules,
    /** The rules asked for a look that did not start yet. */
    asked: computed<ReadonlySet<string>>(() => new Set(asked.value.keys())),
    /** A look of several rules at once, while it runs. */
    round,
    inspect,
  };
};
