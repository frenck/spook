import type { DocumentKind } from "../../drafts/draft.ts";
import { iconId } from "../../icons/icon-catalog.ts";

export function documentIcon(
  kind: DocumentKind,
  state: unknown,
  configured?: unknown,
) {
  if (iconId(configured)) return configured;
  if (kind === "scene") return "mdi:palette";
  if (kind === "dashboard") return "mdi:view-dashboard";
  if (kind === "script")
    return state === "on" ? "mdi:script-text-play" : "mdi:script-text";
  if (state === "off") return "mdi:robot-off";
  if (state === "unavailable") return "mdi:robot-confused";
  return "mdi:robot";
}
