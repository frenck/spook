// The median and the 95th percentile are in milliseconds.
type Measurements = {
  count: number;
  p50: number;
  p95: number;
  failed: number;
  timeouts: number;
};

export type ActivitySnapshot = Measurements & {
  groups: (Measurements & { label: string })[];
};

export type Outcome = "success" | "failed" | "timeout" | "disconnected";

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
    "spook/editor/folder_",
    "spook/editor/ownership",
    "config/category_registry/create",
    "lovelace/",
    "blueprint/",
  ],
  Validation: [
    "spook/editor/validate",
    "spook/editor/dry_run",
    "spook/editor/audit",
    "spook/editor/inspect",
    "spook/editor/point",
    "spook/editor/preview_send",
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
    "spook/editor/recent_runs",
    "spook/editor/run_ending",
    "spook/editor/why",
  ],
  // Before the rest of the editor, which is only read.
  Actions: ["call_service", "spook/editor/run_now"],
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
};
const rules = Object.entries(categories);
export const activityGroups: readonly string[] = Object.freeze([
  ...Object.keys(categories),
  "Other",
]);

export function requestGroup(type: string) {
  return (
    rules.find(([, prefixes]) =>
      prefixes.some((prefix) => type.startsWith(prefix)),
    )?.[0] ?? "Other"
  );
}

type Sample = {
  label: string;
  duration: number;
  failed: boolean;
  timeout: boolean;
};

function summarize(samples: Sample[]): Measurements {
  const times = samples.map((sample) => sample.duration).sort((a, b) => a - b);
  // Nearest rank in milliseconds, rounded only for reporting.
  const percentile = (fraction: number) =>
    Math.round(times[Math.ceil(times.length * fraction) - 1] ?? 0);
  let failed = 0;
  let timeouts = 0;
  for (const sample of samples) {
    if (sample.failed) failed++;
    if (sample.timeout) timeouts++;
  }
  return {
    count: samples.length,
    p50: percentile(0.5),
    p95: percentile(0.95),
    failed,
    timeouts,
  };
}

export function activity() {
  const samples: Sample[] = [];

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
      return begin(requestGroup(type));
    },
    snapshot(): ActivitySnapshot {
      const groups = new Map<string, Sample[]>();
      for (const sample of samples) {
        const group = groups.get(sample.label);
        if (group) group.push(sample);
        else groups.set(sample.label, [sample]);
      }
      return {
        ...summarize(samples),
        groups: Array.from(groups, ([label, group]) => ({
          label,
          ...summarize(group),
        })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
      };
    },
  };
}
