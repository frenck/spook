import type { EditorClient } from "../../../protocol/client.ts";
import { mapping } from "../../../protocol/values.ts";
import type { Entity } from "../../home/entities.ts";

export const historyHours = 3;
export const historyLimit = 100;
const chartLimit = 2000;

export async function recentStates(
  client: Pick<EditorClient, "request">,
  entity: string,
  now = Date.now(),
) {
  const start = now - historyHours * 3_600_000;
  const raw = await client.request("history/history_during_period", {
    entity_ids: [entity],
    start_time: new Date(start).toISOString(),
    end_time: new Date(now).toISOString(),
    include_start_time_state: false,
    significant_changes_only: true,
    minimal_response: true,
    no_attributes: true,
  });
  const rows = mapping(raw) && raw[entity];
  const items: { state: string; timestamp: number }[] = [];
  if (Array.isArray(rows)) {
    // Recorder returns compressed states in chronological order. Ignore
    // attribute-only updates, which carry a distinct last-change timestamp.
    for (let i = rows.length - 1; i >= 0 && items.length <= historyLimit; i--) {
      const row = rows[i];
      if (
        !mapping(row) ||
        typeof row.s !== "string" ||
        typeof row.lu !== "number"
      )
        continue;
      if (row.lc != null && row.lc !== row.lu) continue;
      const timestamp = row.lu * 1000;
      if (timestamp >= start && timestamp <= now)
        items.push({ state: row.s, timestamp });
    }
  }
  return {
    items: items.slice(0, historyLimit),
    limited: items.length > historyLimit,
  };
}

// Unlike the changes picker, a chart needs the state at the left edge.
// Recorder may return a synthetic first row with an older last_changed.
export async function chartStates(
  client: Pick<EditorClient, "request">,
  entity: string,
  hours: number,
  end = Date.now(),
) {
  const start = end - hours * 3_600_000;
  const raw = await client.request("history/history_during_period", {
    entity_ids: [entity],
    start_time: new Date(start).toISOString(),
    end_time: new Date(end).toISOString(),
    include_start_time_state: true,
    significant_changes_only: true,
    minimal_response: true,
    no_attributes: true,
  });
  const rows = mapping(raw) && raw[entity];
  const items: { state: string; timestamp: number }[] = [];
  if (Array.isArray(rows)) {
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i];
      if (
        !mapping(row) ||
        typeof row.s !== "string" ||
        typeof row.lu !== "number" ||
        !Number.isFinite(row.lu)
      )
        continue;
      if (i && row.lc != null && row.lc !== row.lu) continue;
      const timestamp = row.lu * 1000;
      if (timestamp > end || (i && timestamp < start)) continue;
      if (items.length === chartLimit)
        return {
          start: items.at(-1)!.timestamp,
          end,
          items: items.reverse(),
          limited: true,
        };
      items.push({
        state: row.s.slice(0, 120),
        timestamp: Math.max(timestamp, start),
      });
    }
  }
  return { start, end, items: items.reverse(), limited: false };
}

// Keep the event stream independent of the webview render interval.
export function liveHistory() {
  let chart: Awaited<ReturnType<typeof chartStates>> | undefined;
  let dirtyChart = false;
  type Sample = { state: string; timestamp: number };
  // Live changes can arrive before Recorder answers, including when switching periods.
  const pendingSamples: Sample[] = [];
  let present: boolean | undefined;
  function capture(entity: Entity | undefined) {
    // No initial snapshot is different from losing a previously seen state.
    if (!entity && !present) return;
    const restored = present === false && !!entity;
    present = !!entity;
    const now = Date.now();
    const sample = {
      state: entity?.state.slice(0, 120) ?? "unavailable",
      // Reappearing entities may still report their pre-removal last_changed.
      timestamp:
        !restored && entity?.changed
          ? Math.min(now, Date.parse(entity.changed))
          : now,
    };
    if (chart) append(sample);
    else if (pendingSamples.at(-1)?.state !== sample.state) {
      pendingSamples.push(sample);
      if (pendingSamples.length > chartLimit) pendingSamples.shift();
    }
  }
  function append(sample: Sample) {
    if (!chart) return;
    const last = chart.items.at(-1);
    // A late subscription snapshot may already be covered by Recorder.
    if (
      last &&
      (last.state === sample.state || last.timestamp > sample.timestamp)
    )
      return;
    chart.items.push({
      ...sample,
      timestamp: Math.max(chart.start, sample.timestamp),
    });
    if (chart.items.length > chartLimit) {
      chart.items.shift();
      chart.limited = true;
    }
    dirtyChart = true;
  }
  // A chart from before a lost connection ends where the updates ended.
  function plot(hours: number, unit?: string, now = Date.now()) {
    if (!chart || !dirtyChart) return;
    dirtyChart = false;
    const start = Math.max(
      now - hours * 3600000,
      chart.limited ? chart.items[0].timestamp : 0,
    );
    while (chart.items.length > 1 && chart.items[1].timestamp <= start)
      chart.items.shift();
    return {
      ...chart,
      start,
      end: now,
      unit,
    };
  }

  return {
    capture,
    plot,
    get loaded() {
      return !!chart;
    },
    begin(entity: Entity | undefined) {
      chart = undefined;
      capture(entity);
    },
    merge(result: Awaited<ReturnType<typeof chartStates>>) {
      chart = result;
      for (const sample of pendingSamples) append(sample);
      pendingSamples.length = 0;
      dirtyChart = true;
    },
    redraw() {
      dirtyChart = true;
    },
    clear() {
      present = undefined;
      pendingSamples.length = 0;
      chart = undefined;
    },
  };
}
