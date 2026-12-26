import {
  isMap,
  isScalar,
  isSeq,
  LineCounter,
  type Scalar,
  type YAMLMap,
} from "yaml";

import { t } from "../../i18n.ts";
import { parseYaml } from "../yaml/parse.ts";
import { conditionConfig } from "./condition-config.ts";
import { previewExpression } from "./preview-expression.ts";
import { scalar, stateTarget, thresholds, validKeys } from "./state-config.ts";
import { triggerConfig } from "./trigger-config.ts";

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

type Kind = "trigger" | "condition" | "action";
const logical = ["and", "or", "not"];

const templateExplanation = () =>
  t(
    "The template may depend on variables from a run. Spook doesn’t evaluate it in the background. Open a recorded run to see the result.",
  );

function shorthand(node: unknown): node is Scalar {
  const value = scalar(node);
  return typeof value === "string" && /\{[{%#]/u.test(value);
}

function* items(section: unknown) {
  if (!isSeq(section)) yield section;
  else if (!section.tag && !section.anchor) yield* section.items;
}

function enabled(row: unknown): row is YAMLMap {
  return (
    isMap(row) &&
    !row.anchor &&
    !row.tag &&
    !row.has("<<") &&
    (!row.has("enabled") || row.get("enabled") === true)
  );
}

function* enabledRows(section: unknown) {
  for (const row of items(section)) if (enabled(row)) yield row;
}

// Walk only control-flow slots. A disabled parent hides all its descendants,
// and a wait_for_trigger step must never attach another trigger subscription.
function* liveRows(
  kind: Kind,
  section: unknown,
  depth = 0,
): Generator<[Kind, YAMLMap] | ["shorthand", Scalar]> {
  if (depth > 32) return;
  for (const row of items(section)) {
    if (kind === "condition" && shorthand(row)) yield ["shorthand", row];
    if (!enabled(row)) continue;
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
      const condition = row.get("condition", true);
      if (
        kind === "action" &&
        shorthand(condition) &&
        validKeys(row, ["condition"])
      )
        yield ["shorthand", condition];
      else if (logical.includes(String(row.get("condition"))))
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
    } else if (row.has("parallel")) {
      // Each parallel branch accepts a single action or a bare action list.
      const parallel = row.get("parallel", true);
      for (const branch of items(parallel))
        yield* liveRows("action", branch, depth + 1);
    } else if (row.has("sequence")) {
      yield* liveRows("action", row.get("sequence", true), depth + 1);
    }
  }
}

export function observers(
  text: string,
  explain?: (location: SourceLines, reason: string) => void,
  // Text that cannot be read is not the same as text with nothing to observe.
  unreadable?: () => void,
): Observer[] {
  const lines = new LineCounter();
  const doc = parseYaml(text, { lineCounter: lines });
  const root = doc.contents;
  if (doc.errors.length || doc.warnings.length) {
    unreadable?.();
    return [];
  }
  if (!isMap(root) || root.has("use_blueprint")) return [];
  const result: Observer[] = [];
  const line = (offset: number) => lines.linePos(offset).line - 1;
  // YAML ranges are half-open and may include the final newline.
  const sourceLines = ([start, end]: number[]): SourceLines => ({
    line: line(start),
    endLine: line(end - 1),
  });
  function preview(value: unknown) {
    const template = scalar(value);
    if (
      !isScalar(value) ||
      !value.range ||
      typeof template !== "string" ||
      !previewExpression(template)
    )
      return false;
    result.push({
      kind: "template",
      type: "render_template",
      ...sourceLines(value.range),
      templateRange: [value.range[0], value.range[1]],
      fields: { template, strict: true, report_errors: true, timeout: 1 },
    });
    return true;
  }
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
      if (kind === "shorthand") {
        if (!preview(row))
          explain?.(sourceLines(row.range), templateExplanation());
        continue;
      }
      if (kind !== "action") {
        if (
          (row.get(kind) ?? (kind === "trigger" && row.get("platform"))) ===
            "template" &&
          preview(row.get("value_template", true))
        )
          continue;
        const observation =
          kind === "trigger" ? triggerConfig(row) : conditionConfig(row);
        if (!observation && explain && kind === "condition") {
          const type = scalar(row.get("condition", true));
          const template = scalar(row.get("value_template", true));
          if (type === "trigger")
            explain(
              sourceLines(row.range),
              t(
                "This condition checks which trigger started the automation. Open a recorded run to see its trigger ID.",
              ),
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
              t(
                "Home Assistant compares the number returned by value_template with the thresholds. The template can use the entity’s state and run variables. Spook doesn’t render it in the background. Open a recorded run to see the result.",
              ),
            );
          else if (type === "template")
            explain(sourceLines(row.range), templateExplanation());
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
      if (data.anchor || data.tag || data.has("<<")) continue;
      for (const { value } of data.items) {
        if (result.length >= limit) return result;
        preview(value);
      }
    }
  }
  return result;
}
