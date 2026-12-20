import { referenceSource } from "./reference-source.ts";
import {
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  visit,
  type YAMLMap,
} from "yaml";
import {
  actionDataContext,
  at,
  positionAt,
  rows,
  type Context,
} from "../completion/action-position.ts";
import { inTarget, type TargetContext } from "../targets/target-position.ts";

export type DashboardContext =
  | Context
  | TargetContext
  | { kind: "navigation" }
  | { kind: "registry"; target: "area" | "device" | "floor" | "label" };

const gestures = [
  "tap_action",
  "hold_action",
  "double_tap_action",
  "icon_tap_action",
  "icon_hold_action",
  "icon_double_tap_action",
];

// Only follow layout slots. A custom card's other settings and action
// payloads can contain arbitrary mappings with the same keys.
// Strategy payloads never describe a static layout, even for simple values.
function opaque(node: YAMLMap, builtIn = true) {
  const type = node.get("type");
  return (
    node.has("strategy") ||
    (builtIn && typeof type === "string" && type.startsWith("custom:"))
  );
}

function* cards(node: unknown, builtIn: boolean): Generator<YAMLMap> {
  for (const card of rows(node)) {
    if (opaque(card, builtIn)) continue;
    yield card;
    for (const key of ["cards", "card", "entities", "badges", "elements"])
      yield* cards(card.get(key, true), builtIn);
  }
}

export function* dashboardCards(root: YAMLMap, builtIn = false) {
  if (root.has("strategy")) return;
  for (const view of rows(root.get("views", true))) {
    if (opaque(view, builtIn)) continue;
    const header = view.get("header", true);
    if (isMap(header) && !opaque(header, builtIn))
      yield* cards(header.get("card", true), builtIn);
    yield* cards(view.get("badges", true), builtIn);
    yield* cards(view.get("cards", true), builtIn);
    for (const container of [view, view.get("sidebar", true)]) {
      if (!isMap(container) || opaque(container, builtIn)) continue;
      for (const section of rows(container.get("sections", true))) {
        if (opaque(section, builtIn)) continue;
        yield* cards(section.get("cards", true), builtIn);
      }
    }
  }
}

export function* dashboardActions(root: YAMLMap, builtIn = false) {
  for (const card of dashboardCards(root, builtIn)) {
    for (const key of gestures) {
      const action = card.get(key, true);
      if (isMap(action) && !opaque(action, builtIn)) yield action;
    }
  }
}

function tapContext(action: YAMLMap, offset: number) {
  const type = action.get("action");
  if (type !== "perform-action" && type !== "call-service") return;

  const key = type === "perform-action" ? "perform_action" : "service";
  if (at(action.get(key, true), offset)) return { kind: "action" } as const;
  const name = action.get(key);
  if (typeof name !== "string" || !/^[a-z0-9_]+\.[a-z0-9_]+$/.test(name))
    return;
  const data = action.get("data", true) ?? action.get("service_data", true);
  return (
    inTarget(action, { scope: "action", name }, offset) ??
    actionDataContext(data, name, offset)
  );
}

function scalarList(value: unknown, offset: number) {
  return (
    isSeq(value) &&
    value.items.some((item) => isScalar(item) && at(item, offset))
  );
}

// Dashboard visibility uses its own condition language. Older state checks
// omit "condition" and spell the entity key "entity".
function conditionEntity(value: unknown, offset: number): boolean {
  if (!isSeq(value) || value.tag) return false;
  for (const row of rows(value)) {
    if (row.tag || row.has("<<") || opaque(row)) continue;
    const type = row.get("condition");
    if (type === "and" || type === "or" || type === "not") {
      if (conditionEntity(row.get("conditions", true), offset)) return true;
    } else if (
      type === "state" ||
      type === "numeric_state" ||
      (!row.has("condition") && (row.has("state") || row.has("state_not")))
    ) {
      if (row.has("entity") === row.has("entity_id")) continue;
      const entity = row.get(row.has("entity") ? "entity" : "entity_id", true);
      if (isScalar(entity) && !entity.tag && at(entity, offset)) return true;
    }
  }
  return false;
}

function dashboardContext(
  root: YAMLMap,
  offset: number,
  builtIn = false,
): DashboardContext | undefined {
  if (root.has("strategy")) return;
  for (const view of rows(root.get("views", true))) {
    if (opaque(view, builtIn)) continue;
    if (view.get("subview") === true && at(view.get("back_path", true), offset))
      return { kind: "navigation" };
    if (scalarList(view.get("badges", true), offset)) return { kind: "entity" };
  }
  for (const card of dashboardCards(root, builtIn)) {
    if (
      card.get("type") === "area" &&
      !card.get("tap_action") &&
      at(card.get("navigation_path", true), offset)
    )
      return { kind: "navigation" };
    if (
      at(card.get("entity", true), offset) ||
      scalarList(card.get("entities", true), offset) ||
      scalarList(card.get("badges", true), offset)
    )
      return { kind: "entity" };
    if (at(card.get("area", true), offset))
      return { kind: "registry", target: "area" };
    for (const target of ["area", "device", "floor", "label"] as const)
      if (at(card.get(target + "_id", true), offset))
        return { kind: "registry", target };
  }
  for (const action of dashboardActions(root, builtIn)) {
    if (!action.range || offset < action.range[0] || offset >= action.range[1])
      continue;
    if (
      action.get("action") === "navigate" &&
      at(action.get("navigation_path", true), offset)
    )
      return { kind: "navigation" };
    if (
      action.get("action") === "more-info" &&
      at(action.get("entity", true), offset)
    )
      return { kind: "entity" };
    const result = tapContext(action, offset);
    if (result) return result;
  }
  for (const card of dashboardCards(root, true)) {
    if (
      conditionEntity(card.get("visibility", true), offset) ||
      (card.get("type") === "conditional" &&
        conditionEntity(card.get("conditions", true), offset))
    )
      return { kind: "entity" };
  }
}

// A theme can contain spaces, emoji and escaped quotes. Keep the range
// inside the original quotes and only accept literal values in layout slots.
function themeCursor(text: string, cursor: number) {
  const before = text.slice(text.lastIndexOf("\n", cursor - 1) + 1, cursor);
  const blank =
    /(?:^|\s)theme: +$/.test(before) &&
    /^(?: +#.*| *)\r?(?:\n|$)/.test(text.slice(cursor));
  const source = referenceSource(
    blank ? text.slice(0, cursor) + "probe" + text.slice(cursor) : text,
  );
  if (!source) return;
  const { root, safe } = source;
  for (const row of [
    ...rows(root.get("views", true)),
    ...dashboardCards(root, true),
  ]) {
    if (!safe.has(row)) continue;
    const node = row.get("theme", true);
    if (
      !isScalar(node) ||
      !node.range ||
      node.tag ||
      node.anchor ||
      node.type?.startsWith("BLOCK_")
    )
      continue;
    const quote =
      node.type === "QUOTE_SINGLE" || node.type === "QUOTE_DOUBLE" ? 1 : 0;
    const start = node.range[0] + quote;
    const end = node.range[1] - quote;
    if (!quote && start === end) continue;
    if (start > cursor || cursor > end) continue;
    if (blank && start === cursor && node.value === "probe")
      return { kind: "theme" as const, start, end: start };
    const raw = text.slice(start, end);
    if (/[\r\n]|\{[{%#]|\[\[/.test(raw)) return;
    return {
      kind: "theme" as const,
      start,
      end,
      ...(typeof node.value === "string" && raw !== node.value
        ? { decoded: node.value }
        : {}),
    };
  }
}

// A route can include slashes.
// Let YAML identify the whole scalar, excluding comments and outer quotes.
export function dashboardCursor(text: string, cursor: number) {
  const line = text.lastIndexOf("\n", cursor - 1) + 1;
  if (text.slice(line, cursor).includes("theme")) {
    const theme = themeCursor(text, cursor);
    if (theme) return theme;
  }
  const match = /^[ \t]*(?:-[ \t]+)*(navigation_path|back_path):[ \t]+/.exec(
    text.slice(line, cursor),
  );
  if (!match) return positionAt(text, cursor, dashboardContext);

  const root = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
  }).contents;
  if (!isMap(root)) return;
  const offset = line + match[0].length;
  const builtIn = true;
  const context = dashboardContext(root, offset, builtIn);
  if (context?.kind !== "navigation")
    return positionAt(text, cursor, (root, offset) =>
      dashboardContext(root, offset, builtIn),
    );
  let span: { start: number; end: number } | undefined;
  visit(root, {
    Scalar(_, node) {
      if (node.range?.[0] !== offset) return;
      const [start, end] = node.range;
      if (node.type === "PLAIN") span = { start, end };
      if (node.type === "QUOTE_SINGLE" || node.type === "QUOTE_DOUBLE")
        span = { start: start + 1, end: end - 1 };
      return visit.BREAK;
    },
  });
  if (
    !span ||
    cursor < span.start ||
    cursor > span.end ||
    /\r|\n|\{\{|\[\[/.test(text.slice(span.start, span.end))
  )
    return;
  if (context.kind === "navigation") {
    // Leave query parameters and fragments outside the completion edit.
    const value = text.slice(span.start, span.end);
    if (/\{[%#]|^\/\/|^[a-z][a-z0-9+.-]*:/i.test(value)) return;
    const path = value.split(/[?#]/, 1)[0];
    span.end = span.start + path.length;
    if (cursor > span.end) return;
  }
  return { ...span, ...context };
}
