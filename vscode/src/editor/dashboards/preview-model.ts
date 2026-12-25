import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";

import { t } from "../../i18n.ts";
import { referenceSource } from "./reference-source.ts";

export class ViewLimitError extends Error {
  readonly navigation: { title: string; tabs: string[]; index: number };
  constructor(title: string, tabs: string[], index: number) {
    super(
      t(
        "This view exceeds the preview limit of 300 cards and rows or 12 nested levels.",
      ),
    );
    this.navigation = { title, tabs, index };
  }
}

type Card = {
  kind: string;
  title?: string;
  id?: string;
  text?: string;
  children?: Card[];
  columns?: number;
};

function field(node: YAMLMap, key: string) {
  const item = node.get(key, true);
  if (isScalar(item) && !item.tag && typeof item.value === "string")
    return item.value;
}

function entries(node: YAMLMap, key: string) {
  const list = node.get(key, true);
  return isSeq(list) && !list.tag ? list.items : [];
}

// Build a display-only model. Never forward raw YAML, URLs, actions or custom
// card options to the webview. Only the visible view needs live readings.
export function previewModel(
  text: string,
  offset: number,
  selected?: number,
  selectedName?: string,
) {
  if (text.length > 512_000)
    throw Error(t("Dashboard exceeds the preview size limit."));
  const source = referenceSource(text);
  if (!source) throw Error(t("Fix the dashboard YAML to resume the preview."));
  const { root, safe } = source;
  const views = entries(root, "views");
  if (!safe.has(root) || !views.length)
    throw Error(
      t(
        "Preview requires a dashboard with explicit views. Generated strategies are unsupported.",
      ),
    );
  if (views.length > 300)
    throw Error(t("Dashboard exceeds the preview size limit."));
  const dashboardTitle = field(root, "title") || t("Dashboard");
  const atCursor = views.findIndex(
    (view) =>
      isMap(view) &&
      view.range &&
      view.range[0] <= offset &&
      offset < view.range[2],
  );
  const tabs = views.map(
    (view, i) => (isMap(view) && field(view, "title")) || t("View {0}", i + 1),
  );
  // A view that moved keeps its name. One that got a new name keeps its place.
  const named = tabs.flatMap((name, i) => (name === selectedName ? [i] : []));
  let index = Math.max(0, atCursor);
  if (named.length === 1) index = named[0];
  else if (selected !== undefined && selected >= 0 && selected < views.length)
    index = selected;
  const view = views[index];
  const ids = new Set<string>();
  let count = 0;
  function countNode(depth = 0) {
    if (++count > 300 || depth > 12)
      throw new ViewLimitError(dashboardTitle, tabs, index);
  }
  function card(value: unknown, depth = 0, row = false): Card {
    countNode(depth);
    const node = isMap(value) ? value : undefined;
    const type = node && field(node, "type");
    const unsupported = {
      kind: "unsupported",
      title: type || t("Unsupported item"),
    };
    if (node && !safe.has(node)) return unsupported;
    const title = node && (field(node, "name") || field(node, "title"));
    const children = (key: string) =>
      node &&
      entries(node, key).map((child) =>
        card(child, depth + 1, key !== "cards"),
      );
    if (node && !row) {
      switch (type) {
        case "vertical-stack":
        case "horizontal-stack":
        case "grid":
          return {
            kind: type,
            title,
            children: children("cards"),
            columns: Math.min(
              12,
              Math.max(1, Math.trunc(fieldNumber(node, "columns") ?? 3)),
            ),
          };
        case "entities":
        case "glance":
          return { kind: type, title, children: children("entities") };
        case "markdown":
          return { kind: type, title, text: field(node, "content") };
        case "heading":
          return { kind: type, title: field(node, "heading") };
        case "entity":
        case "tile":
        case "light":
        case "sensor":
        case "button":
          break;
        default:
          return unsupported;
      }
    }
    if (!row && !node) return unsupported;
    if (row && type && type !== "entity") return unsupported;
    const id = node
      ? field(node, "entity")
      : isScalar(value) && !value.tag
        ? value.value
        : undefined;
    if (
      typeof id !== "string" ||
      !/^[a-z0-9_]+\.[a-z0-9_]+$/.test(id) ||
      id.length > 255
    )
      return unsupported;
    ids.add(id);
    return { kind: row ? "row" : (type ?? "entity"), title, id };
  }
  const cards: Card[] = [];
  if (isMap(view) && safe.has(view)) {
    const badges = entries(view, "badges");
    if (badges.length) {
      countNode();
      cards.push({
        kind: "glance",
        children: badges.map((b) => card(b, 1, true)),
      });
    }
    for (const entry of entries(view, "cards")) cards.push(card(entry));
    for (const section of entries(view, "sections")) {
      countNode();
      if (!isMap(section) || !safe.has(section))
        cards.push({ kind: "unsupported" });
      else
        cards.push({
          kind: "vertical-stack",
          title: field(section, "title"),
          children: entries(section, "cards").map((c) => card(c, 1)),
        });
    }
  } else
    cards.push({ kind: "unsupported", title: t("Generated or custom view") });
  return {
    title: dashboardTitle,
    tabs,
    index,
    cards,
    ids: [...ids],
  };
}

function fieldNumber(node: YAMLMap, key: string) {
  const value = node.get(key);
  return typeof value === "number" ? value : undefined;
}
