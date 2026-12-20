import { isMap, isScalar, isSeq } from "yaml";
import { navigationPath } from "./dashboard-routes.ts";
import { referenceSource } from "./reference-source.ts";
import { dashboardCalls } from "./dashboard-calls.ts";
import { dashboardActions, dashboardCards } from "./dashboard-position.ts";

type PartLink = {
  kind: "action" | "navigation" | "theme";
  value: string;
  start: number;
  end: number;
};

export function partLinks(
  text: string,
  source = referenceSource(text),
): PartLink[] {
  if (!source) return [];
  const { root, safe } = source;
  const views = root.get("views", true);
  if (!isSeq(views)) return [];
  const links: PartLink[] = [];

  function add(kind: PartLink["kind"], node: unknown) {
    if (
      !isScalar(node) ||
      node.tag ||
      node.anchor ||
      !node.range ||
      typeof node.value !== "string"
    )
      return;
    if (!["PLAIN", "QUOTE_SINGLE", "QUOTE_DOUBLE"].includes(node.type ?? ""))
      return;
    const padding = node.type === "PLAIN" ? 0 : 1;
    const start = node.range[0] + padding;
    const raw = text.slice(start, node.range[1] - padding);
    if (/[\r\n]/.test(raw)) return;
    let value = node.value;
    let end = start + raw.length;
    if (kind === "navigation") {
      value = value.split(/[?#]/, 1)[0].replace(/\/$/, "");
      const original = value;
      if (value.includes("%")) value = navigationPath(node.value)?.path ?? "";
      if (
        !/^\/[a-z0-9_-]+(?:\/[\p{L}\p{M}\p{N}_-]+)*$/u.test(value) ||
        !raw.startsWith(original)
      )
        return;
      end = start + original.length;
    }
    if (
      !value.trim() ||
      value.length > 255 ||
      /\p{Cc}|\{[{%#]|\[\[|:\/\/|[?#]/u.test(value)
    )
      return;
    links.push({ kind, value, start, end });
  }

  for (const view of views.items) {
    if (!isMap(view) || !safe.has(view) || view.has("strategy")) continue;
    const type = view.get("type");
    if (typeof type === "string" && type.startsWith("custom:")) continue;
    add("theme", view.get("theme", true));
    const subview = view.get("subview", true);
    if (isScalar(subview) && !subview.tag && subview.value === true)
      add("navigation", view.get("back_path", true));
  }
  for (const card of dashboardCards(root, true)) {
    if (!safe.has(card)) continue;
    add("theme", card.get("theme", true));
    if (card.get("type") === "area" && !card.get("tap_action"))
      add("navigation", card.get("navigation_path", true));
  }
  for (const row of dashboardActions(root, true)) {
    if (!safe.has(row)) continue;
    const action = row.get("action", true);
    if (isScalar(action) && !action.tag && action.value === "navigate")
      add("navigation", row.get("navigation_path", true));
  }
  for (const { row, node } of dashboardCalls(root))
    if (safe.has(row)) add("action", node);
  return links.sort((a, b) => a.start - b.start);
}
