import { isMap, isScalar, isSeq, parseDocument, visit } from "yaml";
import type { Section } from "../configuration/sections.ts";
import { placeholders } from "../configuration/tags.ts";
import { platformRows } from "../automations/automation-rows.ts";
import type { HomeData } from "../home/home-data.ts";
import type { Scope } from "../home/platform-data.ts";
import { actionName, actionSteps } from "../completion/action-position.ts";
import { optionItem } from "../completion/completion-items.ts";
import {
  boundary,
  enumCorrections,
  inputProblem,
  type InputFields,
  typo,
} from "./input-schema.ts";

type Problem = {
  start: number;
  end: number;
  message: string;
  code?: "action.field";
  replacements: string[];
};
type Literal = {
  field: string;
  index?: number;
  value: number | string;
  quote: string;
  start: number;
  end: number;
};

// Bound background requests even when a large draft contains many actions.
const maxPerScope = 16;
const batchSize = 4;

type Source = Scope | "action";
type Key = {
  field: string;
  start: number;
  end: number;
  quote: string;
  existing: Set<string>;
};
type Group = { scope: Source; name: string; inputs: Literal[]; keys: Key[] };

type Schema = (name: string, scope: Source) => Promise<InputFields>;

export function schemasFor(data: HomeData): Schema {
  return (name, scope) =>
    scope === "action" ? data.schema(name) : data.platforms.schema(scope, name);
}

function literalInputs(
  source: string | Section,
  groups: Map<string, Group>,
  counts: Record<Source, number>,
  mode: Mode,
  offset?: number,
) {
  const local = typeof source !== "string";
  const text = local ? source.text : source;
  const base = local ? source.start : 0;
  const doc = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    customTags: local ? placeholders : undefined,
  });
  if (doc.errors.length || doc.warnings.length || !isMap(doc.contents)) return;
  if (doc.contents.has("use_blueprint")) return;

  // An edit inside an anchor can change other callers too.
  let shared = false;
  visit(doc, {
    Collection(_, node) {
      // An alias outside this section will not appear in the projected tree.
      if (!node.anchor || !local) return;
      shared = true;
      return visit.BREAK;
    },
    Alias() {
      shared = true;
      return visit.BREAK;
    },
  });
  if (shared) return;

  function collect(scope: Source, name: string, data: unknown) {
    if (!isMap(data)) return;
    const id = scope + ":" + name;
    let group = groups.get(id);
    if (!group && counts[scope] >= maxPerScope) return;
    const ensureGroup = () => {
      if (!group) {
        group = { scope, name, inputs: [], keys: [] };
        groups.set(id, group);
        counts[scope]++;
      }
      return group;
    };
    const existing = new Set<string>();
    for (const { key, value } of data.items) {
      if (!isScalar(key) || typeof key.value !== "string") continue;
      if (
        scope !== "action" &&
        !name.includes(".") &&
        ["platform", "trigger", "condition", "alias", "id", "enabled"].includes(
          key.value,
        )
      )
        continue;
      if (
        scope === "action" &&
        mode !== "values" &&
        key.range &&
        !key.anchor &&
        !key.tag &&
        /^[a-zA-Z_][a-zA-Z0-9_-]{0,127}$/.test(key.value)
      ) {
        existing.add(key.value);
        const [start, end] = key.range;
        const raw = text.slice(start, end);
        const quote = raw[0] === "'" || raw[0] === '"' ? raw[0] : "";
        if (
          raw === quote + key.value + quote &&
          (offset === undefined ||
            (offset >= base + start && offset <= base + end))
        )
          ensureGroup().keys.push({
            field: key.value,
            start: start + base,
            end: end + base,
            quote,
            existing,
          });
      }
      if (mode === "keys") continue;
      const items = isSeq(value) ? value.items : [value];
      for (const [index, item] of items.entries()) {
        if (!isScalar(item) || item.anchor || !item.range) continue;
        const start = item.range[0] + base;
        const end = item.range[1] + base;
        if (offset !== undefined && (offset < start || offset > end)) continue;
        if (typeof item.value === "string") {
          // Skip dynamic values, coercible strings, and block scalars.
          if (
            !/^[a-z_][a-z0-9_-]{2,63}$/i.test(item.value) ||
            !["PLAIN", "QUOTE_SINGLE", "QUOTE_DOUBLE"].includes(
              item.type ?? "",
            ) ||
            /^(yes|no|true|false|on|off|null)$/i.test(item.value)
          )
            continue;
        } else if (
          typeof item.value !== "number" ||
          !Number.isFinite(item.value)
        )
          continue;
        ensureGroup().inputs.push({
          field: key.value,
          index: isSeq(value) ? index : undefined,
          value: item.value,
          quote:
            item.type === "QUOTE_SINGLE"
              ? "'"
              : item.type === "QUOTE_DOUBLE"
                ? '"'
                : "",
          start,
          end,
        });
      }
    }
  }
  for (const step of actionSteps(doc.contents)) {
    const name = actionName(step);
    if (
      !name ||
      step.has("service_template") ||
      (step.has("action") && step.has("service"))
    )
      continue;
    collect("action", name, step.get("data", true));
    collect("action", name, step.get("data_template", true));
  }
  if (mode === "keys") return;
  for (const { scope, platform, row } of platformRows(doc.contents)) {
    collect(
      scope,
      platform,
      platform.includes(".") ? row.get("options", true) : row,
    );
  }
}

type Mode = "all" | "values" | "keys";

export function unknownActionFields(
  text: string,
  schema: Schema,
  cancelled: () => boolean,
) {
  return checkInputs(text, schema, cancelled, "keys");
}

export function inputProblems(
  text: string,
  schema: Schema,
  cancelled: () => boolean,
  offset?: number,
  checkKeys = true,
) {
  return checkInputs(
    text,
    schema,
    cancelled,
    checkKeys ? "all" : "values",
    offset,
  );
}

export function configurationInputProblems(
  sections: Section[],
  schema: Schema,
  cancelled: () => boolean,
  offset?: number,
  checkKeys = true,
) {
  return checkInputs(
    sections,
    schema,
    cancelled,
    checkKeys ? "all" : "values",
    offset,
  );
}

async function checkInputs(
  source: string | Section[],
  schema: Schema,
  cancelled: () => boolean,
  mode: Mode,
  offset?: number,
): Promise<Problem[]> {
  if (cancelled()) return [];
  // Share the lookup budget across the entire file, not each list item.
  const pending = new Map<string, Group>();
  const counts = { action: 0, trigger: 0, condition: 0 };
  if (typeof source === "string")
    literalInputs(source, pending, counts, mode, offset);
  else
    for (const section of source) {
      if (
        offset !== undefined &&
        (offset < section.start || offset > section.end)
      )
        continue;
      literalInputs(section, pending, counts, mode, offset);
    }
  const groups = [...pending.values()];
  const problems: Problem[] = [];
  for (let i = 0; i < groups.length; i += batchSize) {
    const batch = groups.slice(i, i + batchSize);
    const schemas = await Promise.all(
      batch.map(({ name, scope }) =>
        schema(name, scope).catch(() => undefined),
      ),
    );
    if (cancelled()) return [];
    for (const [index, { name, inputs, keys }] of batch.entries()) {
      const fields = schemas[index];
      if (fields?.closed) {
        for (const { field, start, end, quote, existing } of keys) {
          if (fields.has(field)) continue;
          const matches = [...fields.keys()]
            .filter(
              (candidate) => !existing.has(candidate) && typo(field, candidate),
            )
            .slice(0, 5);
          const hint = matches.length
            ? " Did you mean " + matches.join(" or ") + "?"
            : "";
          problems.push({
            start,
            end,
            code: "action.field",
            message: `“${field}” is not a supported field for ${name}.${hint}`,
            replacements: matches.map((candidate) => quote + candidate + quote),
          });
        }
      }
      for (const {
        field,
        index: position,
        value,
        quote,
        start,
        end,
      } of inputs) {
        const definition = schemas[index]?.get(field);
        const input =
          position === undefined
            ? definition
            : definition?.prefixItems?.[position];
        if (!input) continue;
        if (typeof value === "string") {
          const choices = enumCorrections(input, value);
          if (!choices.length) continue;
          const replacements = choices.map(
            (choice) =>
              quote +
              (optionItem({ value: choice }, quote).insertText ?? choice) +
              quote,
          );
          problems.push({
            start,
            end,
            message: `${name} · ${field} — Did you mean ${choices.join(" or ")}?`,
            replacements,
          });
          continue;
        }
        const message = inputProblem(input, value);
        const limit = boundary(input, value);
        if (message)
          problems.push({
            start,
            end,
            replacements: limit === undefined ? [] : [String(limit)],
            message: `${name} · ${field} — ${message}`,
          });
      }
    }
  }
  return problems.sort((a, b) => a.start - b.start);
}
