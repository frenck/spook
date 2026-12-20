import { activityGroups, subscriptionGroups } from "../../protocol/activity.ts";
import { mapping } from "../../protocol/values.ts";
import { displayName } from "../home.ts";
import type { Remote } from "../session.ts";

// These rows also form the entire clipboard report. Only local group names
// and aggregate measurements belong here.
export function activityRows(
  activity: ReturnType<NonNullable<Remote["client"]["activity"]>>,
) {
  const { pending, subscriptions, count, p50, p95, failed, timeouts } =
    activity;
  const rows = [
    { label: "Pending requests", description: String(pending) },
    { label: "Active subscriptions", description: String(subscriptions) },
  ];
  for (const group of activity.subscriptionGroups ?? []) {
    if (
      subscriptionGroups.includes(group.label) &&
      Number.isSafeInteger(group.count) &&
      group.count > 0
    )
      rows.push({
        label: "Active · " + group.label,
        description: String(group.count),
      });
  }
  rows.push({
    label: "Recent requests",
    description: `${count} completed (up to 100)`,
  });
  if (count) {
    rows.push(
      {
        label: "Latency",
        description: `Median ${p50} ms · 95th percentile ${p95} ms`,
      },
      {
        label: "Failures",
        description: `${failed} total · ${timeouts} timed out`,
      },
    );
    for (const group of activity.groups) {
      if (activityGroups.includes(group.label))
        rows.push({
          label: `Requests · ${group.label}`,
          description: String(group.count),
        });
    }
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
    "editor.shared_yaml",
    "editor.search",
    "editor.validate",
    "editor.audit",
  ],
  Navigation: ["editor.find", "editor.esphome", "editor.handoff"],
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
    "editor.preview_card",
  ],
  Templates: ["template.check", "template.format", "template.functions"],
  Suggestions: [
    "action.schema",
    "platform.schema",
    "yaml.structure",
    "target.registry",
  ],
  Icons: ["icons.catalog", "mdi.paths"],
  Investigation: ["entity.runs", "linked.runs", "xray.browse"],
};

const names: Record<string, string> = {
  "editor.files": "workspace files",
  "editor.shared_yaml": "browse shared YAML",
  "editor.find": "search Home Assistant by synonym and location",
  "editor.esphome": "find ESPHome devices",
  "editor.handoff": "open items from Home Assistant",
  "automation.categories": "automation categories",
  "editor.ownership": "document sources",
  "editor.categories": "document categories",
  "editor.edit_category": "edit folders",
  "editor.change_category": "change category",
  "editor.change_icon": "change icon",
  "editor.change_labels": "change labels",
  "editor.inspect": "inspect",
  "script.inspect": "inspect scripts",
  "editor.preview_card": "preview cards",
  "action.schema": "actions",
  "platform.schema": "platforms",
  "yaml.structure": "YAML structure",
  "target.registry": "targets",
  "mdi.paths": "Material Design Icons",
  "entity.runs": "entity runs",
  "linked.runs": "linked runs",
  "xray.browse": "X-Ray",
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
      .filter((key) => offered(key) === supported)
      .map((key) => names[key] ?? key.split(".")[1])
      .join(", ");
    return description ? [{ label, description }] : [];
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
  const account = mapping(user) ? user : undefined;
  const admin = account?.is_admin;
  return {
    status: config ? `Connected · ${config.ms} ms` : "Connection test failed",
    identity: displayName(account?.name, "Name unavailable"),
    permissions:
      admin === true
        ? "Administrator"
        : admin === false
          ? "Not an administrator"
          : "Permissions unverified",
    mcp: !config ? "Unknown" : config.mcp ? "Loaded" : "Not loaded",
  };
}
