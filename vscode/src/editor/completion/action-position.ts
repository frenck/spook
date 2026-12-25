import { isMap, isScalar, isSeq, parseDocument, type YAMLMap } from "yaml";
import { scriptTarget } from "../scripts/target.ts";

export type Context =
  | { kind: "action" }
  | {
      kind: "entity";
      action?: string;
      domain?: string | string[];
      existing?: string[];
    }
  | { kind: "field"; action: string; existing: string[]; scriptEntity?: string }
  | { kind: "option"; action: string; field: string; scriptEntity?: string };

export function* rows(section: unknown): Generator<YAMLMap> {
  if (isMap(section)) yield section;
  if (isSeq(section)) {
    for (const row of section.items) if (isMap(row)) yield row;
  }
}

// Only descend into actual sequences. Variables and service data may also
// contain mappings with keys like "action", "target" or "sequence".
export function* steps(section: unknown): Generator<YAMLMap> {
  for (const row of rows(section)) {
    yield row;
    for (const key of ["then", "else", "default", "sequence"])
      yield* steps(row.get(key, true));
    // A parallel branch can itself be a list of actions.
    const parallel = row.get("parallel", true);
    if (isSeq(parallel)) {
      for (const branch of parallel.items) yield* steps(branch);
    } else yield* steps(parallel);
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

const targetKeys = [
  "entity_id",
  "device_id",
  "area_id",
  "floor_id",
  "label_id",
];

// Read the original step, never the temporary YAML used for completion.
export function actionTarget(text: string, offset: number) {
  const doc = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    logLevel: "error",
  });
  if (doc.errors.length || !isMap(doc.contents)) return;
  for (const step of actionSteps(doc.contents)) {
    const action = step.get("action", true) ?? step.get("service", true);
    if (
      !isScalar(action) ||
      !action.range ||
      offset < action.range[0] ||
      offset >= action.range[1]
    )
      continue;
    if (
      !actionName(step) ||
      action.tag ||
      step.tag ||
      step.has("<<") ||
      (step.has("action") && step.has("service")) ||
      step.has("service_template")
    )
      return;
    if (targetKeys.some((key) => step.has(key))) return;
    for (const key of ["data", "data_template"]) {
      if (!step.has(key)) continue;
      const data = step.get(key, true);
      if (
        !isMap(data) ||
        data.tag ||
        data.has("<<") ||
        targetKeys.some((key) => data.has(key))
      )
        return;
    }
    const target = step.get("target", true);
    if (!isMap(target) || target.tag || target.items.length !== 1) return;
    const ids = target.get("entity_id", true);
    if (isSeq(ids) && (ids.items.length !== 1 || ids.tag)) return;
    const entity = isSeq(ids) ? ids.items[0] : ids;
    if (
      isScalar(entity) &&
      !entity.tag &&
      typeof entity.value === "string" &&
      /^[a-z0-9_]+\.[a-z0-9_]+$/.test(entity.value)
    )
      return entity.value;
    return;
  }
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
    const context = actionDataContext(data, action, offset);
    if (context) return context;

    if (action !== "script.turn_on" || !isMap(data)) continue;
    const variables = data.get("variables", true);
    if (!isMap(variables) || variables.tag || variables.has("<<")) continue;
    const entity = scriptTarget(step);
    if (!entity) continue;
    const input = actionDataContext(variables, action, offset, entity);
    if (input) return input;
  }
}

export function actionDataContext(
  data: unknown,
  action: string,
  offset: number,
  scriptEntity?: string,
): Context | undefined {
  if (!isMap(data)) return;
  const owner = scriptEntity ? { action, scriptEntity } : { action };
  for (const { key, value } of data.items) {
    if (!isScalar(key) || typeof key.value !== "string") continue;
    if (at(key, offset)) {
      const existing = data.items.flatMap((item) =>
        item.key !== key && isScalar(item.key) ? [String(item.key.value)] : [],
      );
      return { kind: "field", ...owner, existing };
    }
    if (at(value, offset))
      return !scriptEntity && key.value === "entity_id"
        ? { kind: "entity", action }
        : { kind: "option", ...owner, field: key.value };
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
    /^[ \t]*(\w[\w.-]*|)$/.exec(before) ??
    (/^[\w.-]*[ \t]*:/.test(after)
      ? /^[ \t]*(?:-[ \t]+)+(\w[\w.-]*|)$/.exec(before)
      : null);
  if (key) {
    const suffix = /^[\w.-]*(?:[ \t]*:[ \t]*|(?=\s|$))/.exec(after);
    if (!suffix) return;
    const start = cursor - key[1].length;
    return { start, end: cursor + suffix[0].length, offset: start, key: true };
  }

  // Keep the surrounding quotes out of the replacement, but include them
  // when matching the scalar's source offset in the YAML tree.
  // Flow mappings can put the owner and several fields on one line. The
  // YAML tree below still decides whether the scalar is a supported slot.
  const inline =
    /(?:\[|,|[,{][ \t]*\w+:)[ \t]*(["']?)([\p{L}\p{M}\p{N}_.+-]*)$/u.exec(
      before,
    );
  const value =
    inline ??
    /^[ \t]*(?:-[ \t]+)*(?:\w[\w.-]*:[ \t]+|-[ \t]+)(["']?)([\p{L}\p{M}\p{N}_.+-]*)$/u.exec(
      before,
    );
  const suffix = inline
    ? /^([\p{L}\p{M}\p{N}_.+-]*)(["']?)(?=[ \t]*(?:,|\]|\}|\r?$))/u.exec(after)
    : /^([\p{L}\p{M}\p{N}_.+-]*)(["']?)(?:[ \t]+#.*)?\s*$/u.exec(after);
  if (!value || !suffix || value[1] !== suffix[2]) return;
  const start = cursor - value[2].length;
  const end = cursor + suffix[1].length;
  return { start, end, offset: start - value[1].length, key: false };
}

export function positionAt<T extends { kind: string }>(
  text: string,
  cursor: number,
  resolve: (root: YAMLMap, offset: number) => T | undefined,
  original?: ReturnType<typeof parseDocument>,
): ({ start: number; end: number } & T) | undefined {
  const token = tokenAt(text, cursor);
  if (!token) return;
  const { start, end, offset, key } = token;
  // Hovering a complete value needs no placeholder. Keep repairing partial
  // keys and malformed documents for completion and hover alike.
  const root =
    original && !original.errors.length && !key && start < end
      ? original.contents
      : parseDocument(
          text.slice(0, start) + (key ? "field: " : "value") + text.slice(end),
          { stringKeys: true },
        ).contents;
  if (!isMap(root)) return;
  const result = resolve(root, offset);
  if (result && key === (result.kind === "field"))
    return { start, end, ...result };
}

export function completionPosition(text: string, cursor: number) {
  return positionAt(text, cursor, actionContext);
}

export function documentReference(
  text: string,
  cursor: number,
  locate: (
    text: string,
    cursor: number,
  ) =>
    | { start: number; end: number; kind: string }
    | undefined = completionPosition,
) {
  const span = locate(text, cursor);
  if (!span) return;
  const id = text.slice(span.start, span.end);
  if (span.kind === "entity" && /^(automation|script)\.[a-z0-9_]+$/.test(id))
    return id;
  if (span.kind === "action" && /^script\.[a-z0-9_]+$/.test(id)) return id;
  return;
}

// A blank variables value starts a new mapping only for a single script launch.
export function scriptInputsAt(text: string, cursor: number) {
  const line = text.lastIndexOf("\n", cursor - 1) + 1;
  const match = /^( *)variables: *$/.exec(text.slice(line, cursor));
  if (!match) return;
  const trailing = /^ *(?=\r?\n|$)/.exec(text.slice(cursor));
  if (!trailing) return;
  const start = line + match[1].length + "variables:".length;
  const end = cursor + trailing[0].length;
  const indent = match[1] + "  ";
  const prefix = text.slice(0, start) + "\n" + indent;
  const doc = parseDocument(prefix + "input: ''" + text.slice(end), {
    stringKeys: true,
  });
  if (doc.errors.length || !isMap(doc.contents)) return;
  const field = actionContext(doc.contents, prefix.length);
  if (field?.kind !== "field" || !field.scriptEntity || field.existing.length)
    return;
  return { start, end, indent, ...field };
}
