export type ActivitySnapshot = {
  count: number;
  p50: number;
  p95: number;
  failed: number;
  timeouts: number;
  groups: { label: string; count: number }[];
};

type Outcome = "success" | "failed" | "timeout" | "disconnected";

const streams = new Map([
  ["subscribe_trigger", "Triggers"],
  ["subscribe_condition", "Conditions"],
  ["render_template", "Templates"],
  ["subscribe_entities", "Entity states"],
  ["subscribe_events", "Events"],
]);
export const subscriptionGroups: readonly string[] = Object.freeze([
  ...streams.values(),
  "Other",
]);

export function subscriptionGroup(type: string) {
  return streams.get(type) ?? "Other";
}

// Classify before starting the clock. Neither pending callbacks nor completed
// samples need the command name or any part of the request or response.
const categories = {
  Documents: [
    "spook/editor/open_",
    "spook/editor/create_",
    "spook/editor/save_",
    "spook/editor/delete_",
    "spook/editor/rename_",
    "spook/editor/change_",
    "spook/editor/edit_",
    "spook/editor/dashboard_icon",
    "spook/editor/files",
    "spook/editor/shared_yaml",
    "spook/editor/ownership",
    "config/category_registry/create",
    "lovelace/",
    "blueprint/",
  ],
  Validation: [
    "spook/editor/validate",
    "spook/editor/audit",
    "spook/editor/inspect",
    "spook/editor/point",
    "spook/editor/preview_card",
    "spook/editor/structure",
  ],
  Templates: [
    "spook/template/",
    "render_template",
    "spook/editor/template_functions",
  ],
  "Live updates": [
    "subscribe_",
    "unsubscribe_",
    "config_entries/subscribe",
    "spook/editor/web_listen",
  ],
  "History and traces": [
    "trace/",
    "history/",
    "spook/editor/entity_runs",
    "spook/editor/linked_runs",
  ],
  "Home data": [
    "get_",
    "frontend/",
    "device_automation/",
    "config/",
    "spook/editor/",
    "spook/xray/",
    "explain_target",
    "manifest/",
    "repairs/",
    "system_log/",
  ],
  Actions: ["call_service"],
};
const rules = Object.entries(categories);
export const activityGroups: readonly string[] = Object.freeze([
  ...Object.keys(categories),
  "Other",
]);

export function activity() {
  const samples: {
    label: string;
    duration: number;
    failed: boolean;
    timeout: boolean;
  }[] = [];

  function begin(label: string) {
    const start = performance.now();
    let finished = false;
    return (outcome: Outcome) => {
      if (finished) return;
      finished = true;
      if (samples.length === 100) samples.shift();
      samples.push({
        label,
        duration: performance.now() - start,
        failed: outcome !== "success",
        timeout: outcome === "timeout",
      });
    };
  }

  return {
    start(type: string) {
      return begin(
        rules.find(([, prefixes]) =>
          prefixes.some((prefix) => type.startsWith(prefix)),
        )?.[0] ?? "Other",
      );
    },
    snapshot(): ActivitySnapshot {
      const counts = new Map<string, number>();
      let failed = 0;
      let timeouts = 0;
      for (const sample of samples) {
        counts.set(sample.label, (counts.get(sample.label) ?? 0) + 1);
        if (sample.failed) failed++;
        if (sample.timeout) timeouts++;
      }
      const times = samples
        .map((sample) => sample.duration)
        .sort((a, b) => a - b);
      // Nearest rank in milliseconds, rounded only for reporting.
      const percentile = (fraction: number) =>
        Math.round(times[Math.ceil(times.length * fraction) - 1] ?? 0);
      return {
        count: samples.length,
        p50: percentile(0.5),
        p95: percentile(0.95),
        failed,
        timeouts,
        groups: Array.from(counts, ([label, count]) => ({ label, count })).sort(
          (a, b) => b.count - a.count || a.label.localeCompare(b.label),
        ),
      };
    },
  };
}
