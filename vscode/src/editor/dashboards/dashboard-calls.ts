import { isScalar, type YAMLMap } from "yaml";

import { dashboardActions } from "./dashboard-position.ts";

// Only resolve literal service calls in Home Assistant's gesture slots.
export function* dashboardCalls(root: YAMLMap) {
  if (root.has("strategy")) return;
  for (const row of dashboardActions(root, true)) {
    const gesture = row.get("action", true);
    if (!isScalar(gesture) || gesture.tag) continue;
    const legacy = gesture.value === "call-service";
    if (!legacy && gesture.value !== "perform-action") continue;
    if (
      row.has(legacy ? "perform_action" : "service") ||
      (row.has("data") && row.has("service_data"))
    )
      continue;
    const node = row.get(legacy ? "service" : "perform_action", true);
    if (
      !isScalar(node) ||
      node.tag ||
      typeof node.value !== "string" ||
      !/^[a-z0-9_]+\.[a-z0-9_]+$/.test(node.value)
    )
      continue;
    const section =
      row.has("service_data") || (legacy && !row.has("data"))
        ? "service_data"
        : "data";
    yield {
      name: node.value,
      node,
      row,
      section,
      data: row.get(section, true),
    };
  }
}
