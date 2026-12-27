import { isMap, isScalar, isSeq, visit, type YAMLMap } from "yaml";

import { isEntityId } from "../../../protocol/values.ts";
import { homeReads } from "../../yaml/home-reads.ts";
import { rowLines, type Rows } from "../../yaml/selected-rows.ts";
import { column } from "../../yaml/spans.ts";
import type { ShapeEdit } from "./plan.ts";

type Plain = {
  // The lines of the step in the whole text.
  start: number;
  end: number;
  // What it does, apart from what it does it to.
  same: string;
  ids: string[];
  // The entity_id line and what is below it, counted from the row's start.
  from: number;
  to: number;
  indent: number;
  text: string;
};

// In a file, Home Assistant can read a word without quotes in another way than
// Spook does. 010 is eight there.
function homeValues(data: YAMLMap) {
  const values: unknown[] = [];
  visit(data, {
    Scalar(_, { type, source }) {
      values.push(homeReads(type === "PLAIN" ? (source ?? "") : "text"));
    },
  });
  return values;
}

// An action on entities and nothing else. Anything more, like an alias or a
// comment, would get lost when it becomes one with another.
function plainAction(text: string, row: unknown): Plain | undefined {
  if (!isMap(row) || row.flow || row.anchor) return;
  const lines = rowLines(text, row);
  if (!lines) return;
  const own = text.slice(lines.start, lines.end);
  // A template can give something else for the second step than for the first.
  if (/(?:^|\s)#|\{[{%]/.test(own)) return;
  for (const { key } of row.items)
    if (
      !isScalar(key) ||
      !["action", "target", "data"].includes(String(key.value))
    )
      return;

  const action = row.get("action");
  const target = row.get("target", true);
  if (typeof action !== "string" || !isMap(target) || target.flow) return;
  if (target.items.length !== 1 || !target.has("entity_id")) return;
  const [{ key, value }] = target.items;
  if (!isScalar(key) || !key.range) return;

  const entities = isSeq(value)
    ? value.toJSON()
    : [row.getIn(["target", "entity_id"])];
  const ids = entities.filter(isEntityId);
  if (!ids.length || ids.length !== entities.length) return;

  const range = isSeq(value) || isScalar(value) ? value.range : undefined;
  if (!range) return;
  const [from] = key.range;
  const to = range[0] + text.slice(range[0], range[1]).trimEnd().length;
  const data = row.get("data", true);
  const values: unknown[] = isMap(data)
    ? [data.toJSON(), homeValues(data)]
    : [data ?? null];
  return {
    ...lines,
    same: JSON.stringify([action, ...values]),
    ids,
    from: from - lines.start,
    to: to - lines.start,
    indent: column(text, from),
    text: own,
  };
}

function withEntities({ text, from, to, indent }: Plain, ids: string[]) {
  const lead = "\n" + " ".repeat(indent + 2) + "- ";
  const value =
    ids.length === 1 ? " " + ids[0] : ids.map((id) => lead + id).join("");
  return text.slice(0, from) + "entity_id:" + value + text.slice(to);
}

// Steps in a row that do the same to other entities, as one step. With the
// cursor on one of them, take the ones next to it along.
export function combineSteps(text: string, rows: Rows): ShapeEdit | undefined {
  const { list, index } = rows;
  const own = plainAction(text, list.items[index]);
  if (!own) return;
  const fits = (at: number) => {
    const other = plainAction(text, list.items[at]);
    return other?.same === own.same ? other : undefined;
  };

  const found = [own];
  const chosen = rows.rows.length;
  for (let at = index + 1; at < list.items.length; at++) {
    if (chosen > 1 && at === index + chosen) break;
    const other = fits(at);
    if (!other) break;
    found.push(other);
  }
  if (chosen > 1 && found.length !== chosen) return;
  if (chosen === 1)
    for (let at = index - 1; at >= 0; at--) {
      const other = fits(at);
      if (!other) break;
      found.unshift(other);
    }
  if (found.length < 2) return;

  const ids = found.flatMap((step) => step.ids);
  // Twice a toggle is not the same as once.
  if (new Set(ids).size !== ids.length) return;
  const { start } = found[0];
  const { end } = found[found.length - 1];
  // A comment between two of them has no place in one step.
  if (/(?:^|\s)#/.test(text.slice(start, end))) return;
  return { start, end, head: withEntities(found[0], ids) };
}

// One step for each entity, to give them a color or a moment of their own.
export function splitStep(text: string, rows: Rows): ShapeEdit | undefined {
  if (rows.rows.length !== 1) return;
  const step = plainAction(text, rows.rows[0]);
  if (!step || step.ids.length < 2) return;
  const head = step.ids.map((id) => withEntities(step, [id])).join("\n");
  return { start: rows.start, end: rows.end, head };
}
