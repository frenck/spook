/**
 * The labels of Home Assistant, for the names behind a `label_id` in the
 * code editor. The frontend has no labels on `hass`, so Spook asks for
 * them itself: once a page, the first time a hint wants one, and again
 * when a label comes, goes or is renamed, and after a reconnect. Every
 * user may list the labels and follow their changes.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import type { LabelNames } from "./inlay-hints";

interface LabelEntry {
  label_id: string;
  name: string;
}

let labels: LabelNames | undefined;
let following = false;

// Counts up for every ask, so an answer that arrives late is ignored.
let generation = 0;

/**
 * The labels as Home Assistant last said, by their ID. Undefined until
 * it answered: the first call starts following them, and `changed` is
 * called whenever they are new.
 */
export function followLabels(
  hass: HomeAssistant,
  changed: () => void,
): LabelNames | undefined {
  if (following) {
    return labels;
  }
  following = true;

  const ask = () => {
    const mine = ++generation;
    hass
      .callWS<LabelEntry[]>({ type: "config/label_registry/list" })
      .then((list) => {
        if (mine !== generation || !Array.isArray(list)) {
          return;
        }
        labels = Object.fromEntries(
          list.map((label) => [label.label_id, { name: label.name }]),
        );
        changed();
      })
      .catch(() => {
        // No labels this time: no hints of them, until the next change.
      });
  };

  hass.connection.addEventListener("ready", ask);
  hass.connection.subscribeEvents(ask, "label_registry_updated").catch(() => {
    // Not followed: the labels stay as they were asked the first time.
  });
  ask();
  return labels;
}
