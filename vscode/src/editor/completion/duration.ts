import {
  classicDurationUnits as allUnits,
  classicFor,
} from "../validation/duration.ts";
import { durationUnits } from "./duration-options.ts";
import { fieldsOf } from "./action-fields.ts";
import type { HomeData } from "../home/home-data.ts";
import { mapping } from "../../protocol/values.ts";
import { isMap, isScalar, parseDocument, visit, type YAMLMap } from "yaml";
import { platformRows } from "../automations/automation-rows.ts";
import { placeholders } from "../configuration/tags.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import { common, usesOptions } from "../validation/required-fields.ts";
import { actionName, actionSteps, at } from "./action-position.ts";

type Position = {
  start: number;
  end: number;
  existing: string[];
  owner?: string;
  field: string;
  scope: "action" | "trigger" | "condition" | "delay";
};

// Only identify the field. Its owner's schema decides if it takes a duration.
export function durationPosition(
  text: string,
  offset: number,
  kind: DocumentKind,
): Position | undefined {
  if (kind === "dashboard" || offset < 0 || offset > text.length) return;
  const line = offset ? text.lastIndexOf("\n", offset - 1) + 1 : 0;
  const before = /^ *(\w*)$/.exec(text.slice(line, offset));
  const after = /^\w*(?::(?=\s|$)[ \t]*|(?=[ \t]*(?:#|\r?\n|$)))/.exec(
    text.slice(offset),
  );
  if (!before || !after) return;
  const start = offset - before[1].length;
  const end = offset + after[0].length;
  if (!after[0].includes(":")) {
    const prefix = text.slice(start, end);
    if (!prefix && /^\s*#/.test(text.slice(offset).split("\n", 1)[0])) return;
    if (prefix && !allUnits.some((unit) => unit.startsWith(prefix))) return;
  }
  const doc = parseDocument(
    text.slice(0, start) + "__unit__: " + text.slice(end),
    {
      stringKeys: true,
      customTags: placeholders,
      prettyErrors: false,
      logLevel: "error",
    },
  );
  const root = doc.contents;
  if (
    doc.errors.length ||
    doc.warnings.length ||
    !isMap(root) ||
    root.has("use_blueprint") ||
    root.has("sequence") !== (kind === "script") ||
    ["action", "trigger", "condition"].some(
      (key) => root.has(key) && root.has(key + "s"),
    )
  )
    return;

  // Follow only the path to the temporary key. Merges or dynamic keys on
  // that path could change its owner, while unrelated steps do not matter.
  const path = new Set<YAMLMap>();
  visit(doc, {
    Collection(_, node) {
      if (
        !node.range ||
        start < node.range[0] ||
        start >= node.range[1] ||
        node.tag ||
        node.anchor ||
        node.flow
      )
        return visit.SKIP;
      if (!isMap(node)) return;
      for (const { key } of node.items)
        if (
          !isScalar(key) ||
          key.tag ||
          key.anchor ||
          typeof key.value !== "string" ||
          key.value === "<<" ||
          /\{[{%#]|\[\[/.test(key.value)
        )
          return visit.SKIP;
      path.add(node);
    },
  });

  function fields(row: unknown, scope: Position["scope"], owner?: string) {
    if (!isMap(row) || !path.has(row)) return;
    for (const { key, value } of row.items) {
      if (
        !isScalar(key) ||
        !/^\w+$/.test(String(key.value)) ||
        !isMap(value) ||
        !path.has(value) ||
        !value.items.some((pair) => at(pair.key, start))
      )
        continue;
      const existing = value.items.flatMap(({ key }) =>
        isScalar(key) && !at(key, start) ? [String(key.value)] : [],
      );
      return {
        start,
        end,
        existing,
        scope,
        field: String(key.value),
        ...(owner && { owner }),
      };
    }
  }

  for (const step of actionSteps(root)) {
    if (!path.has(step)) continue;
    const matches = (allowed: string[]) =>
      step.items.every(
        ({ key }) =>
          isScalar(key) &&
          [
            "alias",
            "note",
            "enabled",
            "continue_on_error",
            ...allowed,
          ].includes(String(key.value)),
      );
    if (
      step.has("action") !== step.has("service") &&
      matches([
        "action",
        "service",
        "target",
        "data",
        "entity_id",
        "metadata",
        "response_variable",
      ])
    ) {
      const name = actionName(step);
      const action = step.get(step.has("action") ? "action" : "service", true);
      if (!name || !isScalar(action) || action.tag || action.anchor) continue;
      const result = fields(step.get("data", true), "action", name);
      if (result) return result;
    } else if (step.has("delay") && matches(["delay"])) {
      const result = fields(step, "delay");
      if (result?.field === "delay") return result;
    } else if (
      step.has("wait_template") !== step.has("wait_for_trigger") &&
      matches([
        "wait_template",
        "wait_for_trigger",
        "timeout",
        "continue_on_timeout",
      ])
    ) {
      const result = fields(step, "delay");
      if (result?.field === "timeout") return result;
    }
  }
  for (const { scope, platform, row } of platformRows(root)) {
    if (
      !path.has(row) ||
      (row.has("platform") && row.has("trigger")) ||
      row.has("action") ||
      row.has("service")
    )
      continue;
    const name = row.get(row.has(scope) ? scope : "platform", true);
    if (!isScalar(name) || name.tag || name.anchor) continue;
    const wrapped = platform.includes(".") || usesOptions(scope, row);
    const result = fields(
      wrapped ? row.get("options", true) : row,
      scope,
      platform,
    );
    if (
      result &&
      (wrapped ||
        (!common[scope].has(result.field) &&
          result.field !== "target" &&
          result.field !== "variables"))
    )
      return result;
  }
}

export function classicDurationUnits({
  scope,
  owner,
  field,
}: Position): string[] | undefined {
  if (
    scope === "delay" ||
    (scope !== "action" && owner && field === "for" && classicFor(scope, owner))
  )
    return [...allUnits];
}

export async function durationKeys(position: Position, data?: HomeData) {
  const { scope, owner, field, existing } = position;
  const classic = classicDurationUnits(position);
  if (classic) return classic.filter((unit) => !existing.includes(unit));
  if (!data || !owner || scope === "delay") return [];
  let units: string[];
  if (scope === "action") {
    const fields = fieldsOf((await data.actions()).services, owner);
    units = durationUnits(fields.get(field)?.selector);
  } else {
    const fields = (await data.platforms.catalog(scope)).get(owner)?.fields;
    const meta = mapping(fields) && fields[field];
    units = mapping(meta) ? durationUnits(meta.selector) : [];
  }
  return units.filter((unit) => !existing.includes(unit));
}
