/**
 * Spook's preview features, followed live while the Settings page shows
 * them.
 *
 * `labs/list` says which there are, once. `labs/subscribe` follows each:
 * switched here, in Labs, in another tab or by another administrator, the
 * page shows it. A switch goes through `labs/update`, and shows what Home
 * Assistant answers, never what the page hoped for.
 *
 * The connection subscribes again by itself after a reconnect, and the
 * first event of each subscription says where its switch is now.
 */
import { onScopeDispose, ref, shallowRef } from "vue";
import { useHass } from "../hass";
import {
  spookFeatures,
  type PreviewFeature,
  type PreviewFeatureList,
} from "../labs";

export const useSpookLabs = () => {
  const hass = useHass();
  const features = shallowRef<readonly PreviewFeature[]>([]);
  const loaded = ref(false);
  const failed = ref(false);
  // The features with a switch under way. Their switch waits for the answer.
  const busy = shallowRef<ReadonlySet<string>>(new Set());

  // Counts every event, and notes per feature the last one about it. An
  // event that arrives while a switch is under way is newer than what the
  // switch asked for, and wins.
  let eventCount = 0;
  const lastEvent = new Map<string, number>();

  const replace = (changed: PreviewFeature) => {
    features.value = features.value.map((feature) =>
      feature.preview_feature === changed.preview_feature ? changed : feature,
    );
  };

  let stopped = false;
  const unsubscribes: Promise<(() => Promise<void>) | undefined>[] = [];

  const follow = (feature: PreviewFeature) => {
    const unsubscribe = hass.value.connection
      .subscribeMessage<PreviewFeature>(
        (event) => {
          eventCount++;
          lastEvent.set(event.preview_feature, eventCount);
          replace(event);
        },
        {
          type: "labs/subscribe",
          domain: feature.domain,
          preview_feature: feature.preview_feature,
        },
      )
      .catch(() => {
        // The list said it is there, so this does not happen. If it does,
        // the switch still works, it only stops following other tabs.
        return undefined;
      });
    unsubscribes.push(unsubscribe);
  };

  const start = async () => {
    let answer: PreviewFeatureList;
    try {
      answer = await hass.value.callWS<PreviewFeatureList>({
        type: "labs/list",
      });
    } catch {
      failed.value = true;
      return;
    }

    if (stopped) {
      return;
    }

    features.value = spookFeatures(answer.features);
    loaded.value = true;
    for (const feature of features.value) {
      follow(feature);
    }
  };

  onScopeDispose(() => {
    stopped = true;
    for (const unsubscribe of unsubscribes) {
      // One lost with the connection cannot be ended twice. Home Assistant
      // says so, and that is fine.
      unsubscribe
        .then((stop) => stop?.())
        .catch(() => {
          // Nothing left to end.
        });
    }
  });

  void start();

  /**
   * Switches a preview feature, `true` for on. Throws when Home Assistant
   * refuses, and the switch stays where it was.
   */
  const setFeature = async (
    feature: PreviewFeature,
    enabled: boolean,
  ): Promise<void> => {
    const key = feature.preview_feature;
    busy.value = new Set([...busy.value, key]);
    const asked = eventCount;

    try {
      await hass.value.callWS({
        type: "labs/update",
        domain: feature.domain,
        preview_feature: key,
        enabled,
      });

      // Home Assistant switched it. Unless the subscription told something
      // newer in the meantime, that is where it is now.
      const current = features.value.find(
        (item) => item.preview_feature === key,
      );
      if (current && (lastEvent.get(key) ?? 0) <= asked) {
        replace({ ...current, enabled });
      }
    } finally {
      const still = new Set(busy.value);
      still.delete(key);
      busy.value = still;
    }
  };

  return { features, loaded, failed, busy, setFeature };
};
