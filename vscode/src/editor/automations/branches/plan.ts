import { isMap, isScalar, isSeq, parseDocument, type YAMLMap } from "yaml";
import { inputKey } from "../../configuration/blueprints/usage.ts";
import { rowLines } from "../../yaml/selected-rows.ts";
import { triggerSlots } from "../automation-rows.ts";
import { mappedTriggerIds, type TriggerId } from "../trigger-ids.ts";

type Edit = { start: number; end: number; text: string };

function slug(value: string) {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z\d]+/g, "_")
    .replace(/^_|_$/g, "");
}

// A name for a trigger, from what it waits for.
function describe(row: YAMLMap) {
  const alias = row.get("alias");
  if (typeof alias === "string" && slug(alias)) return slug(alias);

  const text = (key: string) => {
    const value = row.get(key);
    return typeof value === "string" ? value : "";
  };
  const platform = (text("trigger") || text("platform")).split(".").at(-1)!;
  const entity = text("entity_id").split(".")[1];
  const parts = [entity || platform, text("to") || text("event")];
  return slug(parts.join(" ")) || "trigger";
}

function plainKey(row: YAMLMap, names: string[]) {
  for (const { key } of row.items)
    if (isScalar(key) && names.includes(String(key.value)) && key.range)
      return key.range[0];
}

function lineStart(text: string, offset: number) {
  return text.lastIndexOf("\n", offset - 1) + 1;
}

function lineEnd(text: string, offset: number) {
  const newline = text.indexOf("\n", offset);
  const end = newline < 0 ? text.length : newline;
  return text[end - 1] === "\r" ? end - 1 : end;
}

// Put a choose above the steps, with a branch for every trigger that has none
// yet. Triggers without an ID get one.
export function triggerBranches(
  text: string,
  cursor: number,
): Edit[] | undefined {
  const { contents: root, errors } = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    logLevel: "error",
  });
  if (errors.length || !isMap(root) || root.flow) return;
  if (!withinTriggers(text, root, cursor)) return;

  const ids = mappedTriggerIds(root);
  if (!ids) return;
  const definitions = ids.filter(({ role }) => role === "definition");
  const handled = new Set(
    ids.filter(({ role }) => role === "reference").map(({ id }) => id),
  );
  if (new Set(definitions.map(({ id }) => id)).size < 2) return;
  const open = definitions.filter(({ id }) => !handled.has(id));
  if (!open.length) return;

  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const taken = new Set(definitions.map(({ id }) => id));
  const names = new Set<string>();
  const edits: Edit[] = [];
  for (const definition of open) {
    if (!definition.implicit) {
      names.add(definition.id);
      continue;
    }
    const added = newId(text, root, definition, taken);
    if (!added) return;
    const { name, indent, at } = added;
    names.add(name);
    const line = newline + " ".repeat(indent) + "id: " + inputKey(name);
    edits.push({ start: at, end: at, text: line });
  }

  const steps = branches(text, root, [...names], newline);
  if (!steps) return;
  return [...edits, steps].sort((a, b) => b.start - a.start);
}

function withinTriggers(text: string, root: YAMLMap, cursor: number) {
  for (const { key, value } of root.items) {
    if (!isScalar(key) || !key.range) continue;
    const start = lineStart(text, key.range[0]);
    const name = String(key.value);
    if (name === "triggers" || name === "trigger") {
      const end = isSeq(value) && value.range ? value.range[1] : key.range[1];
      if (start <= cursor && cursor <= end) return true;
    }
    if (name === "actions" || name === "action")
      if (start <= cursor && cursor <= lineEnd(text, key.range[1])) return true;
  }
  return false;
}

function newId(
  text: string,
  root: YAMLMap,
  { start }: TriggerId,
  taken: Set<string>,
) {
  const list = root.get("triggers", true) ?? root.get("trigger", true);
  for (const [, row] of triggerSlots(list)) {
    const platform = row.get("trigger", true) ?? row.get("platform", true);
    if (!isScalar(platform) || platform.range?.[0] !== start) continue;
    const key = plainKey(row, ["trigger", "platform"]);
    if (row.flow || key === undefined) return;

    const base = describe(row);
    let name = base;
    for (let i = 2; taken.has(name); i++) name = base + "_" + i;
    taken.add(name);
    const indent = key - lineStart(text, key);
    return { name, indent, at: lineEnd(text, platform.range[1]) };
  }
}

function branches(
  text: string,
  root: YAMLMap,
  names: string[],
  newline: string,
): Edit | undefined {
  const lines = [
    "- choose:",
    ...names.flatMap((name) => [
      "    - conditions:",
      "        - condition: trigger",
      "          id: " + inputKey(name),
      "      sequence: []",
    ]),
  ];
  const written = (indent: number) =>
    lines.map((line) => " ".repeat(indent) + line).join(newline);

  const pair = root.items.find(
    ({ key }) =>
      isScalar(key) && (key.value === "actions" || key.value === "action"),
  );
  if (!isScalar(pair?.key) || !pair.key.range) return;
  const { value } = pair;
  const [keyStart, keyEnd] = pair.key.range;
  if (isSeq(value) && !value.flow) {
    if (value.tag || value.anchor) return;
    const first = rowLines(text, value.items[0]);
    if (!first) return;
    const { start, end } = first;
    const indent = text.slice(start, end).indexOf("-");
    return { start, end: start, text: written(indent) + newline };
  }

  // No steps yet: nothing at all, or an empty list.
  const end = lineEnd(text, keyEnd);
  if (!/^\s*:\s*(?:\[\s*\])?\s*$/.test(text.slice(keyEnd, end))) return;
  const indent = keyStart - lineStart(text, keyStart);
  return { start: keyEnd, end, text: ":" + newline + written(indent + 2) };
}
