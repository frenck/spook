import { isMap, isScalar, isSeq, parseDocument, type YAMLMap } from "yaml";

export type Context =
  | { kind: "action" }
  | { kind: "entity"; action?: string }
  | { kind: "field"; action: string; existing: string[] }
  | { kind: "option"; action: string; field: string };

export function* rows(section: unknown): Generator<YAMLMap> {
  if (isMap(section)) yield section;
  if (isSeq(section)) {
    for (const row of section.items) if (isMap(row)) yield row;
  }
}

// Only descend into actual sequences. Variables and service data may also
// contain mappings with keys like "action", "target" or "sequence".
function* steps(section: unknown): Generator<YAMLMap> {
  for (const row of rows(section)) {
    yield row;
    for (const key of ["then", "else", "default", "parallel", "sequence"])
      yield* steps(row.get(key, true));
    for (const key of ["repeat", "choose"]) {
      for (const branch of rows(row.get(key, true)))
        yield* steps(branch.get("sequence", true));
    }
  }
}

export function* actionSteps(root: YAMLMap) {
  if (root.has("sequence")) {
    if (!root.has("actions") && !root.has("action"))
      yield* steps(root.get("sequence", true));
    return;
  }
  yield* steps(root.get("actions", true) ?? root.get("action", true));
}

export function actionName(step: YAMLMap) {
  const name = step.get("action") ?? step.get("service");
  if (typeof name === "string" && /^[a-z0-9_]+\.[a-z0-9_]+$/.test(name))
    return name;
}

export function at(node: unknown, offset: number): boolean {
  if (isSeq(node)) return node.items.some((item) => at(item, offset));
  return isScalar(node) && node.range?.[0] === offset;
}

function stateEntity(row: YAMLMap, offset: number) {
  const type =
    row.get("condition") ?? row.get("trigger") ?? row.get("platform");
  return (
    (type === "state" || type === "numeric_state") &&
    at(row.get("entity_id", true), offset)
  );
}

export function actionContext(
  root: YAMLMap,
  offset: number,
): Context | undefined {
  if (!root.has("sequence")) {
    for (const key of ["trigger", "triggers", "condition", "conditions"]) {
      for (const row of rows(root.get(key, true)))
        if (stateEntity(row, offset)) return { kind: "entity" };
    }
  }
  for (const step of actionSteps(root)) {
    if (
      at(step.get("action", true), offset) ||
      at(step.get("service", true), offset)
    )
      return { kind: "action" };
    if (stateEntity(step, offset)) return { kind: "entity" };
    const action = actionName(step);
    if (!action) continue;

    const target = step.get("target", true);
    if (isMap(target) && at(target.get("entity_id", true), offset))
      return { kind: "entity", action };

    const data = step.get("data", true);
    if (!isMap(data)) continue;
    for (const { key, value } of data.items) {
      if (!isScalar(key) || typeof key.value !== "string") continue;
      if (at(key, offset)) {
        const existing = data.items.flatMap((item) =>
          item.key !== key && isScalar(item.key)
            ? [String(item.key.value)]
            : [],
        );
        return { kind: "field", action, existing };
      }
      if (at(value, offset))
        return key.value === "entity_id"
          ? { kind: "entity", action }
          : { kind: "option", action, field: key.value };
    }
  }
}

function tokenAt(text: string, cursor: number) {
  const lineStart = text.lastIndexOf("\n", cursor - 1) + 1;
  const newline = text.indexOf("\n", cursor);
  const line = text.slice(lineStart, newline < 0 ? undefined : newline);
  const column = cursor - lineStart;
  const before = line.slice(0, column);
  const after = line.slice(column);
  const key =
    /^[ \t]*(\w*)$/.exec(before) ??
    (/^\w*:/.test(after) ? /^[ \t]*(?:-[ \t]+)+(\w*)$/.exec(before) : null);
  if (key) {
    const suffix = /^\w*(?::[ \t]*|(?=\s|$))/.exec(after);
    if (!suffix) return;
    const start = cursor - key[1].length;
    return { start, end: cursor + suffix[0].length, offset: start, key: true };
  }

  // Keep the surrounding quotes out of the replacement, but include them
  // when matching the scalar's source offset in the YAML tree.
  const value =
    /^[ \t]*(?:-[ \t]+)*(?:\w+:[ \t]+|-[ \t]+)(["']?)([\p{L}\p{M}\p{N}_.-]*)$/u.exec(
      before,
    );
  const suffix = /^([\p{L}\p{M}\p{N}_.-]*)(["']?)(?:[ \t]+#.*)?\s*$/u.exec(
    after,
  );
  if (!value || !suffix || value[1] !== suffix[2]) return;
  const start = cursor - value[2].length;
  const end = cursor + suffix[1].length;
  return { start, end, offset: start - value[1].length, key: false };
}

function entityRow(node: unknown, offset: number): boolean {
  const value = isMap(node) ? node.get("entity", true) : node;
  return isScalar(value) && value.range?.[0] === offset;
}

function entityList(node: unknown, offset: number) {
  return isSeq(node) && node.items.some((item) => entityRow(item, offset));
}

// Only follow dashboard layout slots. A custom card's other settings
// can contain arbitrary mappings, including keys named "entity".
function cardEntity(node: unknown, offset: number): boolean {
  for (const card of rows(node)) {
    if (
      entityRow(card, offset) ||
      entityList(card.get("entities", true), offset) ||
      cardEntity(card.get("cards", true), offset) ||
      cardEntity(card.get("card", true), offset)
    )
      return true;
  }
  return false;
}

function dashboardContext(root: YAMLMap, offset: number): Context | undefined {
  for (const view of rows(root.get("views", true))) {
    if (
      entityList(view.get("badges", true), offset) ||
      cardEntity(view.get("cards", true), offset)
    )
      return { kind: "entity" };
    for (const section of rows(view.get("sections", true))) {
      if (cardEntity(section.get("cards", true), offset))
        return { kind: "entity" };
    }
  }
}

// Give even a half-written field a valid YAML node. Match its source
// position in the parsed tree so text inside block scalars cannot qualify.
export function positionAt<T extends { kind: string }>(
  text: string,
  cursor: number,
  resolve: (root: YAMLMap, offset: number) => T | undefined,
): ({ start: number; end: number } & T) | undefined {
  const token = tokenAt(text, cursor);
  if (!token) return;
  const { start, end, offset, key } = token;
  const source =
    text.slice(0, start) + (key ? "field: " : "value") + text.slice(end);
  const root = parseDocument(source, { stringKeys: true }).contents;
  if (!isMap(root)) return;
  const result = resolve(root, offset);
  if (result && key === (result.kind === "field"))
    return { start, end, ...result };
}

export function completionPosition(text: string, cursor: number) {
  return positionAt(text, cursor, actionContext);
}

export function dashboardPosition(text: string, cursor: number) {
  return positionAt(text, cursor, dashboardContext);
}

export function documentReference(
  text: string,
  cursor: number,
  locate = completionPosition,
) {
  const span = locate(text, cursor);
  if (!span) return;
  const id = text.slice(span.start, span.end);
  if (span.kind === "entity" && /^(automation|script)\.[a-z0-9_]+$/.test(id))
    return id;
  if (span.kind === "action" && /^script\.[a-z0-9_]+$/.test(id)) return id;
  return;
}
