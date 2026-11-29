/**
 * Spook's label and what carries it, kept up to date while a page shows it.
 *
 * `spook/exclusions/list` is a list, not a subscription. So it is asked
 * again whenever a registry says something changed that could move the
 * label: an entity, a device or an area got it or lost it, or a label came,
 * went or got renamed. Home Assistant's own events, the ones the frontend
 * follows to keep `hass` up to date. Not `hass` itself: it leaves disabled
 * entities out, and a disabled entity can carry the label.
 */
import {
  fetchSpookExclusions,
  type SpookExclusions,
} from "@spook/shared/websocket/exclusions-list";
import { onScopeDispose, ref, shallowRef } from "vue";
import { useHass } from "../hass";
import { problemOf, RETRY_AFTER, type RulesProblem } from "./rules";

/** The registry events that can change what carries the label, or its name. */
export const REGISTRY_EVENTS = [
  "entity_registry_updated",
  "device_registry_updated",
  "area_registry_updated",
  "label_registry_updated",
] as const;

/**
 * How long to wait after a registry event before asking. A label put on 50
 * entities at once is 50 events, and one ask.
 */
export const SETTLE_FOR = 250;

interface LabelEntry {
  label_id: string;
  name: string;
}

export const useSpookExclusions = () => {
  const hass = useHass();
  const exclusions = shallowRef<SpookExclusions>();
  // The label's name the way this home has it: somebody may have renamed
  // it, and Spook named it in the language of the house.
  const labelName = ref<string>();
  const loaded = ref(false);
  const problem = ref<RulesProblem>();

  let stopped = false;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  // Counts up for every ask, so an answer that arrives after a newer ask
  // started is recognised and dropped.
  let generation = 0;

  const read = async () => {
    const current = ++generation;
    clearTimeout(retryTimer);
    retryTimer = undefined;

    let answer: SpookExclusions;
    let name: string | undefined;
    try {
      answer = await fetchSpookExclusions(hass.value);
      if (answer.label_id !== null) {
        const labels = await hass.value.callWS<LabelEntry[]>({
          type: "config/label_registry/list",
        });
        name = labels.find((label) => label.label_id === answer.label_id)?.name;
      }
    } catch (error) {
      if (current !== generation || stopped) {
        return;
      }
      problem.value = problemOf(error);
      loaded.value = true;
      if (problem.value !== "failed") {
        retryTimer = setTimeout(() => void read(), RETRY_AFTER);
      }
      return;
    }

    if (current !== generation || stopped) {
      return;
    }
    exclusions.value = answer;
    labelName.value = name;
    problem.value = undefined;
    loaded.value = true;
  };

  const readSoon = () => {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      settleTimer = undefined;
      void read();
    }, SETTLE_FOR);
  };

  const connection = hass.value.connection;
  const unsubscribes = REGISTRY_EVENTS.map((eventType) =>
    connection.subscribeEvents(readSoon, eventType).catch(() => undefined),
  );

  // The connection is back, after Home Assistant restarted or the network
  // dropped. What changed meanwhile, no event told.
  const reconnected = () => void read();
  connection.addEventListener("ready", reconnected);

  onScopeDispose(() => {
    stopped = true;
    clearTimeout(settleTimer);
    clearTimeout(retryTimer);
    connection.removeEventListener("ready", reconnected);
    for (const unsubscribe of unsubscribes) {
      unsubscribe
        .then((stop) => stop?.())
        .catch(() => {
          // Gone with the connection already.
        });
    }
  });

  void read();

  return { loaded, problem, exclusions, labelName };
};
