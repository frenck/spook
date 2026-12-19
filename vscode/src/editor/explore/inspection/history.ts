import type { EditorClient } from "../../../protocol/client.ts";
import { mapping } from "../../../protocol/values.ts";

export const historyHours = 3;
export const historyLimit = 100;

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
