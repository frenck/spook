import { mapping } from "../../protocol/values.ts";
import type { Draft } from "./draft.ts";

export function accessIssue(
  error: unknown,
): "replaced" | "inaccessible" | undefined {
  if (!mapping(error)) return;
  if (error.code === "document_replaced") return "replaced";
  if (error.code === "not_editable" || error.code === "not_found")
    return "inaccessible";
}

export function affectsDraft(
  type: string,
  event: unknown,
  draft: Pick<Draft, "kind" | "ref" | "key">,
) {
  const data = (event as { data?: Record<string, unknown> })?.data;
  switch (type) {
    case "entity_registry_updated":
      return (
        draft.kind !== "dashboard" &&
        (data?.entity_id === draft.ref.id ||
          data?.old_entity_id === draft.ref.id)
      );
    case "state_changed":
      return (
        draft.kind !== "dashboard" &&
        data?.entity_id === draft.ref.id &&
        data.new_state === null
      );
    case "automation_reloaded":
      return draft.kind === "automation";
    case "scene_reloaded":
      return draft.kind === "scene";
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
