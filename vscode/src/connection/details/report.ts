import { countText, t } from "../../i18n.ts";
import { activityGroups, subscriptionGroups } from "../../protocol/activity.ts";
import { mapping } from "../../protocol/values.ts";
import { displayName } from "../home.ts";
import type { Remote } from "../session.ts";

function measured(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// These rows also form the entire clipboard report. Only local group names
// and aggregate measurements belong here.
export function activityRows(
  activity: ReturnType<NonNullable<Remote["client"]["activity"]>>,
) {
  const { pending, subscriptions, count, p50, p95, failed, timeouts } =
    activity;
  const rows: {
    label: string;
    description: string;
    key?: string;
    group?: "active" | "requests";
    category?: string;
    metric?: number;
  }[] = [];
  if (measured(pending))
    rows.push({
      key: "Pending requests",
      label: t("Pending requests"),
      description: String(pending),
    });
  if (measured(subscriptions))
    rows.push({
      key: "Active subscriptions",
      label: t("Active subscriptions"),
      description: String(subscriptions),
    });
  for (const group of activity.subscriptionGroups ?? []) {
    if (
      subscriptionGroups.includes(group.label) &&
      Number.isSafeInteger(group.count) &&
      group.count > 0
    )
      rows.push({
        label: t("Active") + " · " + t(group.label),
        group: "active",
        category: t(group.label),
        description: String(group.count),
      });
  }
  if (!measured(count) || count > 100) return rows;
  rows.push({
    key: "Recent requests",
    label: t("Recent requests"),
    description: t("{0} completed (up to 100)", count),
    metric: count,
  });
  if (!count) return rows;
  if (measured(p50) && measured(p95) && p50 <= p95)
    rows.push({
      key: "Latency",
      label: t("Latency"),
      description: t("Median {0} ms · 95th percentile {1} ms", p50, p95),
    });
  if (
    measured(failed) &&
    measured(timeouts) &&
    timeouts <= failed &&
    failed <= count
  )
    rows.push({
      key: "Failures",
      label: t("Failures"),
      description: t("{0} total · {1} timed out", failed, timeouts),
      metric: failed,
    });
  for (const group of activity.groups) {
    const { label, count: size, p50, p95, failed, timeouts } = group;
    if (
      !activityGroups.includes(label) ||
      !measured(size) ||
      !size ||
      size > count
    )
      continue;
    const complete =
      measured(p50) &&
      measured(p95) &&
      p50 <= p95 &&
      measured(failed) &&
      measured(timeouts) &&
      timeouts <= failed &&
      failed <= size;
    rows.push({
      label: t("Requests") + " · " + t(label),
      group: "requests",
      category: t(label),
      description: complete
        ? t(
            "{0} · median {1} ms · p95 {2} ms · {3} failed · {4} timed out",
            countText(size, "{0} request", "{0} requests"),
            p50,
            p95,
            failed,
            timeouts,
          )
        : String(size),
    });
  }
  return rows;
}

// Group the capabilities from the handshake by what people do in the editor.
// This is a report only. Home Assistant checks access on every operation.
const features = {
  Automations: [
    "automation.open",
    "automation.create",
    "automation.save",
    "automation.delete",
  ],
  Scripts: ["script.open", "script.create", "script.save", "script.delete"],
  Scenes: ["scene.open", "scene.create", "scene.save", "scene.delete"],
  Dashboards: [
    "dashboard.open",
    "dashboard.routes",
    "dashboard.sources",
    "dashboard.create",
    "dashboard.save",
    "dashboard.rename",
    "dashboard.icon",
    "dashboard.delete",
  ],
  Documents: [
    "editor.files",
    "editor.folder",
    "editor.search",
    "editor.validate",
    "editor.audit",
    "editor.ignored",
    "editor.fill_in_blueprint",
    "editor.create_helper",
  ],
  Navigation: [
    "editor.find",
    "editor.esphome",
    "editor.handoff",
    "editor.addresses",
  ],
  Categories: [
    "automation.categories",
    "editor.categories",
    "editor.ownership",
    "editor.change_category",
    "editor.edit_category",
    "editor.change_icon",
    "editor.change_labels",
  ],
  Inspection: [
    "editor.inspect",
    "script.inspect",
    "editor.reveal",
    "editor.preview_dashboard",
  ],
  Templates: [
    "template.check",
    "template.format",
    "template.functions",
    "editor.helper_hints",
  ],
  Suggestions: [
    "action.schema",
    "platform.schema",
    "yaml.structure",
    "target.registry",
  ],
  Icons: ["icons.catalog", "mdi.paths"],
  Investigation: [
    "entity.runs",
    "linked.runs",
    "entity.why",
    "automation.why_not",
    "editor.dry_run",
    "editor.run_now",
    "xray.browse",
    "editor.notes",
  ],
};

const names: Record<string, string> = {
  "editor.files": "workspace files",
  "editor.folder": "open the configuration folder",
  "editor.find": "search Home Assistant by synonym and location",
  "editor.esphome": "find ESPHome devices",
  "editor.handoff": "open items from Home Assistant",
  "editor.addresses": "more addresses for one home",
  "automation.categories": "automation categories",
  "editor.ownership": "item sources",
  "editor.categories": "item categories",
  "editor.edit_category": "edit folders",
  "editor.change_category": "change category",
  "editor.change_icon": "change icon",
  "editor.change_labels": "change labels",
  "editor.ignored": "ignore in the whole home",
  "editor.fill_in_blueprint": "fill in blueprints",
  "editor.create_helper": "create helpers",
  "editor.inspect": "inspect",
  "script.inspect": "inspect scripts",
  "editor.preview_dashboard": "preview dashboards",
  "editor.helper_hints": "suggest helpers of Spook",
  "action.schema": "actions",
  "platform.schema": "platforms",
  "yaml.structure": "YAML structure",
  "target.registry": "targets",
  "mdi.paths": "Material Design Icons",
  "entity.runs": "entity runs",
  "linked.runs": "linked runs",
  "entity.why": "why an entity changed",
  "automation.why_not": "why an automation did not run",
  "editor.dry_run": "what a draft would do now",
  "editor.run_now": "run now",
  "xray.browse": "X-Ray",
  "editor.notes": "read Spook notes",
};

export function featureGroups(
  capabilities: string[],
  supported: boolean,
  desktop: boolean,
) {
  function offered(key: string) {
    if (
      key === "editor.handoff" &&
      !desktop &&
      !capabilities.includes("editor.web_handoff")
    )
      return false;
    return capabilities.includes(key);
  }
  return Object.entries(features).flatMap(([label, keys]) => {
    const description = keys
      // A browser keeps no homes, so there is nothing to give an address to.
      .filter((key) => desktop || key !== "editor.addresses")
      .filter((key) => offered(key) === supported)
      .map((key) => t(names[key] ?? key.split(".")[1]))
      .join(", ");
    return description ? [{ label: t(label), description }] : [];
  });
}

export async function connectionReport({ client }: Remote) {
  const started = performance.now();
  const [config, user] = await Promise.all([
    client
      .request<unknown>("get_config")
      .then((value) => {
        if (!mapping(value) || !Array.isArray(value.components)) return;
        return {
          ms: Math.round(performance.now() - started),
          mcp: value.components.includes("mcp_server"),
        };
      })
      .catch(() => undefined),
    client.request<unknown>("auth/current_user").catch(() => undefined),
  ]);
  return reportOf(config, user);
}

// Without any answer, it says that nothing is known.
export function reportOf(
  config?: { ms: number; mcp: boolean },
  user?: unknown,
) {
  const account = mapping(user) ? user : undefined;
  const admin = account?.is_admin;
  return {
    latency: config?.ms,
    status: config
      ? t("Connected · {0} ms", config.ms)
      : t("Connection test failed"),
    identity: displayName(account?.name, t("Name unavailable")),
    permissions:
      admin === true
        ? t("Administrator")
        : admin === false
          ? t("Not an administrator")
          : t("Permissions unverified"),
    mcp: !config ? t("Unknown") : config.mcp ? t("Loaded") : t("Not loaded"),
  };
}
