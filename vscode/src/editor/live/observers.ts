import { scalar, stateTarget, thresholds, validKeys } from "./state-config.ts";
import { triggerConfig } from "./trigger-config.ts";
import { conditionConfig } from "./condition-config.ts";
import {
  isMap,
  isScalar,
  isSeq,
  LineCounter,
  parseDocument,
  type YAMLMap,
} from "yaml";
import { rows } from "../completion/action-position.ts";

export type SourceLines = {
  line: number;
  endLine: number;
  templateRange?: [number, number];
};

export type Observer = SourceLines & {
  kind: "trigger" | "condition" | "template";
  type: "subscribe_trigger" | "subscribe_condition" | "render_template";
  fields: Record<string, unknown>;
};

const limit = 24;
const entity = /^[a-z0-9_]+\.[a-z0-9_]+$/;

// Preview direct state lookups and simple numeric conditionals. Never
// run arbitrary Jinja, loops or action configuration in the background.
const id = String.raw`(?:'[a-z0-9_]+\.[a-z0-9_]+'|"[a-z0-9_]+\.[a-z0-9_]+")`;
const value = String.raw`(?:'[^'{}\\\r\n]+'|"[^"{}\\\r\n]+")`;
const check = String.raw`is_state\(\s*${id}\s*,\s*${value}\s*\)`;
const number = String.raw`-?\d+(?:\.\d+)?`;
const simple = new RegExp(
  String.raw`^\s*\{\{\s*(?:states\(\s*${id}\s*\)|${check}|${number}\s+if\s+${check}\s+else\s+${number})\s*\}\}\s*$`,
);

type Kind = "trigger" | "condition" | "action";
const logical = ["and", "or", "not"];

function* enabledRows(section: unknown) {
  if (isSeq(section) && (section.tag || section.anchor)) return;
  for (const row of rows(section)) {
    if (row.has("enabled") && row.get("enabled") !== true) continue;
    if (!row.anchor && !row.tag && !row.has("<<")) yield row;
  }
}

// Walk only control-flow slots. A disabled parent hides all its descendants,
// and a wait_for_trigger step must never attach another trigger subscription.
function* liveRows(
  kind: Kind,
  section: unknown,
  depth = 0,
): Generator<[Kind, YAMLMap]> {
  if (depth > 32) return;
  for (const row of enabledRows(section)) {
    if (kind === "trigger") {
      // Home Assistant flattens one level of single-key trigger groups.
      if (row.has("triggers")) {
        if (
          depth === 0 &&
          row.items.length === 1 &&
          validKeys(row, ["triggers"])
        )
          yield* liveRows(kind, row.get("triggers", true), depth + 1);
      } else yield [kind, row];
      continue;
    }
    const group = logical.find((key) => row.has(key));
    if (kind === "condition" || row.has("condition") || group) {
      if (logical.includes(String(row.get("condition"))))
        yield* liveRows("condition", row.get("conditions", true), depth + 1);
      else if (group && !row.has("condition"))
        yield* liveRows("condition", row.get(group, true), depth + 1);
      else yield ["condition", row];
      continue;
    }
    if (row.has("action") || row.has("service")) {
      yield ["action", row];
    } else if (row.has("if")) {
      yield* liveRows("condition", row.get("if", true), depth + 1);
      yield* liveRows("action", row.get("then", true), depth + 1);
      yield* liveRows("action", row.get("else", true), depth + 1);
    } else if (row.has("choose")) {
      for (const branch of enabledRows(row.get("choose", true))) {
        yield* liveRows("condition", branch.get("conditions", true), depth + 1);
        yield* liveRows("action", branch.get("sequence", true), depth + 1);
      }
      yield* liveRows("action", row.get("default", true), depth + 1);
    } else if (row.has("repeat")) {
      for (const repeat of enabledRows(row.get("repeat", true))) {
        yield* liveRows("condition", repeat.get("while", true), depth + 1);
        yield* liveRows("action", repeat.get("sequence", true), depth + 1);
        yield* liveRows("condition", repeat.get("until", true), depth + 1);
      }
    } else if (row.has("parallel") || row.has("sequence")) {
      const key = row.has("parallel") ? "parallel" : "sequence";
      yield* liveRows("action", row.get(key, true), depth + 1);
    }
  }
}

export function observers(
  text: string,
  explain?: (location: SourceLines, reason: string) => void,
): Observer[] {
  const lines = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lines, stringKeys: true });
  const root = doc.contents;
  if (
    doc.errors.length ||
    doc.warnings.length ||
    !isMap(root) ||
    root.has("use_blueprint")
  )
    return [];
  const result: Observer[] = [];
  const line = (offset: number) => lines.linePos(offset).line - 1;
  // YAML ranges are half-open and may include the final newline.
  const sourceLines = ([start, end]: number[]): SourceLines => ({
    line: line(start),
    endLine: line(end - 1),
  });
  const script = root.has("sequence");
  if (script && (root.has("actions") || root.has("action"))) return [];
  for (const slot of ["trigger", "condition", "action"] as const) {
    if (script && slot !== "action") continue;
    const plural = slot + "s";
    if (root.has(slot) && root.has(plural)) continue;
    const section = script
      ? root.get("sequence", true)
      : root.get(root.has(slot) ? slot : plural, true);
    for (const [kind, row] of liveRows(slot, section)) {
      if (result.length >= limit) return result;
      if (!row.range) continue;
      if (kind !== "action") {
        const observation =
          kind === "trigger" ? triggerConfig(row) : conditionConfig(row);
        if (!observation && explain && kind === "condition") {
          const type = scalar(row.get("condition", true));
          const template = scalar(row.get("value_template", true));
          if (type === "trigger")
            explain(
              sourceLines(row.range),
              "This condition checks which trigger started the automation. Open a recorded run to see its trigger ID.",
            );
          else if (
            type === "numeric_state" &&
            typeof template === "string" &&
            template.trim() &&
            stateTarget(row, [
              "condition",
              "above",
              "below",
              "value_template",
            ]) &&
            thresholds(row)
          )
            explain(
              sourceLines(row.range),
              "Home Assistant compares the number returned by value_template with the thresholds. The template can use the entity’s state and run variables. Spook doesn’t render it in the background. Open a recorded run to see the result.",
            );
          else if (type === "template")
            explain(
              sourceLines(row.range),
              "The template may depend on variables from a run. Spook doesn’t evaluate it in the background. Open a recorded run to see the result.",
            );
        }
        if (observation)
          result.push({
            kind,
            type:
              kind === "trigger" ? "subscribe_trigger" : "subscribe_condition",
            ...sourceLines(row.range),
            fields: { [kind]: observation },
          });
        continue;
      }
      const action = row.get("action") ?? row.get("service");
      const data = row.get("data", true);
      if (typeof action !== "string" || !entity.test(action) || !isMap(data))
        continue;
      for (const { value } of data.items) {
        if (result.length >= limit) return result;
        if (
          !isScalar(value) ||
          !value.range ||
          typeof value.value !== "string" ||
          value.value.length > 512 ||
          !simple.test(value.value)
        )
          continue;
        result.push({
          kind: "template",
          type: "render_template",
          ...sourceLines(value.range),
          templateRange: [value.range[0], value.range[1]],
          fields: {
            template: value.value,
            strict: true,
            report_errors: true,
            timeout: 1,
          },
        });
      }
    }
  }
  return result;
}
