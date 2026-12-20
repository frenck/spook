import { isScalar, isSeq, type YAMLMap } from "yaml";
import { referenceSource } from "../reference-source.ts";
import { visibilityRows } from "./rows.ts";

type Position = {
  kind: "key" | "type" | "state" | "attribute" | "option";
  field?: string;
  start: number;
  end: number;
  quote: "" | "'" | '"';
  word: string;
  condition?: string;
  existing: string[];
  existingStates?: string[];
  entity?: string;
  colon: boolean;
};

function literal(node: unknown) {
  if (
    isScalar(node) &&
    !node.tag &&
    !node.anchor &&
    typeof node.value === "string" &&
    !/[\p{Cc}\p{Cf}]|\{[{%#]|\[\[\[/u.test(node.value)
  )
    return node.value;
}

function entityId(row: YAMLMap) {
  if (row.has("entity") === row.has("entity_id")) return;
  const id = literal(row.get(row.has("entity") ? "entity" : "entity_id", true));
  if (id && /^[a-z0-9_]+\.[a-z0-9_]+$/.test(id)) return id;
}

export function visibilityPosition(
  text: string,
  offset: number,
): Position | undefined {
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return;
  if (!text.includes("visibility") && !text.includes("conditions")) return;
  const before = text.slice(text.lastIndexOf("\n", offset - 1) + 1, offset);
  const newline = text.indexOf("\n", offset);
  const after = text
    .slice(offset, newline < 0 ? undefined : newline)
    .replace(/\r$/, "");
  const prefix =
    /(?:^ *(?:- +)?|[,{\[] *)(["']?(?:condition|state|state_not|attribute|match_mode|away|weekdays)["']? *: *)?(["']?)([\w.-]*)$/.exec(
      before,
    );
  if (!prefix) return;
  const [, field, q, left] = prefix;
  const quote = q as Position["quote"];
  const right = /^[\w.-]*/.exec(after)![0];
  const closed = quote && after[right.length] === quote;
  const rest = after.slice(right.length + (closed ? 1 : 0));
  const colon = !field && /^ *:/.test(rest);
  if (colon && quote && !closed) return;
  if (!colon && !/^(?: *(?:[,}\]]|$)| +#)/.test(rest)) return;
  const word = left + right;
  const start = offset - left.length;
  const end = offset + right.length;
  const base = { start, end, quote, word, colon };
  const space = field?.endsWith(":") ? " " : "";
  const probe = start - quote.length + space.length;
  const head = text.slice(0, start - quote.length) + space;
  const tail = text.slice(end + (closed ? 1 : 0));

  // A dash can start either a new visibility row or a state in a list.
  // Try a mapping key for the first case, a scalar for the second.
  function find(keySlot: boolean): Position | undefined {
    const token = quote + (colon ? word : "spook_probe") + quote;
    const source = referenceSource(
      head + token + (keySlot && !colon ? ": " : "") + tail,
    );
    if (!source) return;
    const here = (node: unknown) =>
      isScalar(node) &&
      !node.tag &&
      !node.anchor &&
      node.range?.[0] === probe &&
      node.range[1] === probe + token.length;
    function otherValues(list: unknown) {
      if (!isSeq(list) || list.tag || list.anchor || !list.items.some(here))
        return;
      const values: string[] = [];
      for (const item of list.items) {
        if (here(item)) continue;
        const value = literal(item);
        if (value === undefined) return;
        values.push(value);
      }
      return values;
    }
    for (const row of visibilityRows(source.root, source.safe)) {
      if (!row.range || row.range[0] > probe || row.range[1] < probe) continue;
      const condition = literal(row.get("condition", true));
      const entity = entityId(row);
      const existing: string[] = [];
      for (const { key } of row.items) {
        const name = literal(key);
        if (!name) return;
        if (!keySlot || !here(key)) existing.push(name);
      }
      const context = {
        ...base,
        existing,
        ...(entity && { entity }),
        ...(condition && { condition }),
      };
      if (keySlot) {
        if (row.items.some(({ key }) => here(key)))
          return { ...context, kind: "key" };
        continue;
      }
      if (here(row.get("condition", true)))
        return {
          ...base,
          existing,
          kind: "type",
          ...(word && { condition: word }),
          ...(entity && { entity }),
        };
      if (condition === "location") {
        if (here(row.get("away", true)))
          return { ...context, kind: "option", field: "away" };
        if (!row.has("locations") && here(row.get("match_mode", true)))
          return { ...context, kind: "option", field: "match_mode" };
        continue;
      }
      if (condition === "time") {
        const weekdays = row.get("weekdays", true);
        if (here(weekdays))
          return { ...context, kind: "option", field: "weekdays" };
        const existingStates = otherValues(weekdays);
        if (existingStates)
          return {
            ...context,
            kind: "option",
            field: "weekdays",
            existingStates,
          };
        continue;
      }
      if (
        !entity ||
        (condition && condition !== "state" && condition !== "numeric_state")
      )
        continue;
      if (here(row.get("attribute", true)))
        return { ...context, kind: "attribute" };
      if (
        condition === "numeric_state" ||
        row.has("attribute") ||
        row.has("state") === row.has("state_not")
      )
        continue;
      const state = row.get(row.has("state") ? "state" : "state_not", true);
      if (here(state)) return { ...context, kind: "state" };
      const existingStates = otherValues(state);
      if (existingStates) return { ...context, kind: "state", existingStates };
    }
  }
  if (colon) return find(true);
  if (field || quote) return find(false);
  return find(true) ?? find(false);
}
