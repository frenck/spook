import { countText, t } from "../../../i18n.ts";
import { mapping } from "../../../protocol/values.ts";

// What Home Assistant says it did not read for an answer, in words. An empty
// list is the only thing that makes "nothing uses this" true.
export function unreadParts(unread: unknown): string[] {
  if (!mapping(unread)) return [];

  const length = (list: unknown) => (Array.isArray(list) ? list.length : 0);
  const parts: string[] = [];
  const broken = length(unread.dashboards_not_loaded);
  if (broken)
    parts.push(
      countText(
        broken,
        "{0} dashboard that did not load",
        "{0} dashboards that did not load",
      ),
    );

  const generated = length(unread.dashboards_drawn_by_home_assistant);
  if (generated)
    parts.push(
      countText(
        generated,
        "{0} dashboard that Home Assistant draws itself",
        "{0} dashboards that Home Assistant draws itself",
      ),
    );

  const disabled = mapping(unread.disabled)
    ? Object.values(unread.disabled).reduce<number>(
        (sum, n) => sum + (typeof n === "number" && n > 0 ? n : 0),
        0,
      )
    : 0;
  if (disabled)
    parts.push(
      countText(
        disabled,
        "{0} disabled automation or script",
        "{0} disabled automations and scripts",
      ),
    );

  const unsure = length(unread.unsure);
  if (unsure)
    parts.push(
      countText(
        unsure,
        "{0} item that could not be read in full",
        "{0} items that could not be read in full",
      ),
    );
  return parts;
}

export function notChecked(parts: string[]) {
  return t("Not checked: {0}.", parts.join(", "));
}
