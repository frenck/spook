import { isAlias, isMap, isScalar, isSeq, type YAMLMap } from "yaml";
import { typo } from "../validation/input-schema.ts";
import { cardFields } from "./card-fields.ts";
import { cardSlots } from "./card-position.ts";
import { cardTypes } from "./card-types.ts";
import { literal, type Problem } from "./dashboard-problem.ts";
import { referenceSource } from "./reference-source.ts";

// Only require inputs checked by the frontend when the card is configured.
const required = new Map([
  ...[
    "gauge",
    "thermostat",
    "light",
    "sensor",
    "weather-forecast",
    "alarm-panel",
    "media-control",
  ].map((type) => [type, ["entity"]] as [string, string[]]),
  ["history-graph", ["entities"]],
  ["statistics-graph", ["entities"]],
  ["tile", ["entity"]],
  ["entity", ["entity"]],
  ["entities", ["entities"]],
  ["markdown", ["content"]],
  ["area", ["area"]],
  ["iframe", ["url"]],
  ["conditional", ["conditions", "card"]],
  ["grid", ["cards"]],
  ["horizontal-stack", ["cards"]],
  ["vertical-stack", ["cards"]],
  ["picture", ["image", "image_entity"]],
]);

export function requiredFields(type: string, existing: string[]) {
  if (
    type === "picture" &&
    (existing.includes("image") || existing.includes("image_entity"))
  )
    return [];
  return required.get(type) ?? [];
}

function absent(row: YAMLMap, field: string) {
  const node = row.get(field, true);
  return (
    node === undefined ||
    (isScalar(node) &&
      !node.tag &&
      !node.anchor &&
      (node.value === null || node.value === ""))
  );
}

export function cardProblems(
  text: string,
  source = referenceSource(text),
): Problem[] {
  const results: Problem[] = [];
  if (!source) return results;
  for (const row of cardSlots(source.root, source.safe)) {
    const token = literal(row.get("type", true), text);
    if (!token || !Object.hasOwn(cardTypes, token.value)) continue;
    const { value: type, start, end } = token;
    const fields = cardFields(type);
    const title = cardTypes[type].title;
    const corrected = new Set<string>();
    for (const { key } of row.items) {
      const name = literal(key, text);
      if (!name || name.value.length < 3 || Object.hasOwn(fields, name.value))
        continue;
      const matches = Object.keys(fields).filter((field) =>
        typo(name.value.toLowerCase(), field),
      );
      if (matches.length !== 1 || row.has(matches[0])) continue;
      const replacement = matches[0];
      corrected.add(replacement);
      results.push({
        start: name.start,
        end: name.end,
        code: "dashboard.card.field",
        message: `Possible typo in the ${title} card. Did you mean “${replacement}”?`,
        replacement,
      });
    }
    const missing: string[] = [];
    for (const key of required.get(type) ?? []) {
      if (corrected.has(key)) continue;
      if (absent(row, key)) {
        missing.push(key);
        continue;
      }
      const node = row.get(key, true);
      if (!node || isAlias(node) || node.tag || node.anchor || !node.range)
        continue;
      const list = ["cards", "conditions", "entities"].includes(key);
      if (
        isSeq(node) &&
        !node.items.length &&
        (type === "history-graph" || type === "statistics-graph")
      ) {
        results.push({
          start: node.range[0],
          end: node.range[1],
          code: "dashboard.card.required",
          message: `Add at least one entity to the ${title} card.`,
        });
        continue;
      }
      if ((list && !isSeq(node)) || (key === "card" && !isMap(node))) {
        const name = row.items.find(
          (pair) => isScalar(pair.key) && pair.key.value === key,
        );
        const field = literal(name?.key, text);
        if (field)
          results.push({
            start: field.start,
            end: field.end,
            code: "dashboard.card.shape",
            message: `The ${title} card expects ${list ? "a list" : "a single card mapping"} under “${key}”.`,
          });
      }
    }
    if (missing.length && (type !== "picture" || missing.length === 2))
      results.push({
        start,
        end,
        code: "dashboard.card.required",
        message: `The ${title} card needs ${missing.map((key) => "“" + key + "”").join(type === "picture" ? " or " : " and ")}.`,
      });
  }
  return results.sort((a, b) => a.start - b.start);
}
