import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import type { Entity } from "../../home/entities.ts";
import { chartStates, liveHistory } from "./history.ts";

function without(message: string) {
  return { items: [], start: 0, end: 0, message };
}

// The history chart on the page of one entity: what Recorder has, and what
// came in live since.
export function pageTimeline(
  id: string,
  page: {
    visible: () => boolean;
    // The history is in, so everything can be painted.
    loaded: () => void;
    // Only the chart has something new.
    moved: () => void;
  },
) {
  const timeline = liveHistory();
  let hours = 3;
  let version = 0;
  let unavailable = false;
  let clock: ReturnType<typeof setTimeout> | undefined;

  async function load(
    remote: Remote,
    entity: Entity | undefined,
    period = hours,
  ) {
    hours = period;
    const own = ++version;
    unavailable = false;
    timeline.begin(entity);
    try {
      const result = await chartStates(remote.client, id, hours);
      if (!page.visible() || own !== version) return;
      timeline.merge(result);
      page.loaded();
    } catch {
      if (!page.visible() || own !== version) return;
      unavailable = true;
      page.moved();
    }
  }

  // Only gives something when the chart changed since the last time.
  function plot(now: {
    live: boolean;
    offline: boolean;
    seen?: number;
    unit?: string;
  }) {
    if (unavailable) {
      unavailable = false;
      return without(
        t("History unavailable. Check that Recorder and History are enabled."),
      );
    }
    if (now.offline && !timeline.loaded)
      return without(t("The connection was lost before the history was read."));

    const chart = timeline.plot(
      hours,
      now.unit,
      now.offline ? now.seen : undefined,
    );
    // The time axis shows minutes. Advance quiet charts from the local
    // samples without fetching Recorder or repainting attributes.
    if (chart && now.live && chart.items.length && !clock) {
      clock = setTimeout(
        () => {
          clock = undefined;
          timeline.redraw();
          page.moved();
        },
        60_000 - (Date.now() % 60_000),
      );
    }
    return chart;
  }

  function stopClock() {
    clearTimeout(clock);
    clock = undefined;
  }

  return {
    hours: () => hours,
    load,
    plot,
    stopClock,
    capture: timeline.capture,
    redraw: timeline.redraw,
    clear: timeline.clear,

    // The page is hidden, or the home is gone.
    pause() {
      stopClock();
      version++;
      unavailable = false;
    },
  };
}
