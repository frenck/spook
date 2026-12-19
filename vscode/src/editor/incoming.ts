import type { Draft } from "./draft.ts";

export function affectsDraft(type: string, event: unknown, draft: Draft) {
  const data = (event as { data?: Record<string, unknown> })?.data;
  switch (type) {
    case "automation_reloaded":
      return draft.kind === "automation";
    case "service_registered":
    case "service_removed":
      return (
        draft.kind === "script" &&
        data?.domain === "script" &&
        data.service === draft.key
      );
    case "lovelace_updated":
      return draft.kind === "dashboard" && data?.url_path === draft.key;
    case "panels_updated":
      return draft.kind === "dashboard";
    default:
      return false;
  }
}
