import { t } from "../../i18n.ts";
import type { ValidationSection } from "../configuration/sections.ts";
import type { HomeData } from "../home/home-data.ts";
import { requiredFields } from "./required-fields.ts";
import {
  literalInputs,
  type Group,
  type Mode,
  type Source,
  type Key,
} from "./input-sites.ts";
import { fieldKey, optionItem } from "../completion/completion-items.ts";
import {
  boundary,
  enumCorrections,
  excludedFields,
  inputProblem,
  listProblem,
  type InputFields,
  typo,
} from "./input-schema.ts";

const batchSize = 4;

type Problem = {
  start: number;
  end: number;
  message: string;
  code?:
    | `${Source}.field`
    | "action.conflict"
    | `${Source}.required`
    | "input.length";
  replacements: string[];
};
type Schema = (name: string, scope: Source) => Promise<InputFields>;

export function schemasFor(data: HomeData): Schema {
  return (name, scope) =>
    scope === "action" ? data.schema(name) : data.platforms.schema(scope, name);
}

export function fieldProblems(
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
  sections: ValidationSection[],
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
  source: string | ValidationSection[],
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
    for (const [
      index,
      { name, inputs, keys, scope, sites },
    ] of batch.entries()) {
      const fields = schemas[index];
      if (!fields) continue;
      problems.push(...keyProblems(name, scope, keys, fields));
      for (const { start, end, existing } of sites) {
        const missing = requiredFields(scope, fields, existing);
        if (!missing.length) continue;
        const owner =
          scope === "action"
            ? name
            : scope === "trigger"
              ? t("The {0} trigger", name)
              : t("The {0} condition", name);
        problems.push({
          start,
          end,
          code: `${scope}.required`,
          message: t(
            "{0} requires {1}.",
            owner,
            missing.map((id) => `“${id}”`).join(", "),
          ),
          replacements: [],
        });
      }
      for (const {
        field,
        index: position,
        value,
        quote,
        start,
        end,
      } of inputs) {
        const definition = fields.get(field);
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
            message: `${name} · ${field} — ${t("Did you mean {0}?", choices.join(t(" or ")))}`,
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

function keyProblems(
  name: string,
  scope: Source,
  keys: Key[],
  fields: InputFields,
): Problem[] {
  const problems: Problem[] = [];
  for (const { field, start, end, quote, existing, length } of keys) {
    const definition = fields.get(field);
    if (definition && length !== undefined) {
      const message = listProblem(definition, length);
      if (message)
        problems.push({
          start,
          end,
          code: "input.length",
          message: `${name} · ${field} — ${message} ${t("Found {0}.", length)}`,
          replacements: [],
        });
    }
    if (scope === "action" && fields.exclusivePairs) {
      const conflicts = fields.exclusivePairs.flatMap(([a, b]) => {
        const other = field === a ? b : field === b ? a : undefined;
        return other && (existing.get(other) ?? Infinity) < start
          ? [other]
          : [];
      });
      if (conflicts.length)
        problems.push({
          start,
          end,
          code: "action.conflict",
          message: t(
            "{0} cannot use “{1}” together with {2}. Choose one.",
            name,
            field,
            conflicts.map((key) => `“${key}”`).join(t(" or ")),
          ),
          replacements: [],
        });
    }
    if (!fields.closed || fields.has(field)) continue;
    const excluded = excludedFields(fields, existing);
    const matches = [...fields.keys()]
      .filter(
        (candidate) =>
          !existing.has(candidate) &&
          !excluded.has(candidate) &&
          typo(field, candidate),
      )
      .slice(0, 5);
    const hint = matches.length
      ? " " + t("Did you mean {0}?", matches.join(t(" or ")))
      : "";
    const owner =
      scope === "action"
        ? name
        : scope === "trigger"
          ? t("the {0} trigger", name)
          : t("the {0} condition", name);
    problems.push({
      start,
      end,
      code: `${scope}.field`,
      message:
        t("“{0}” is not a supported field for {1}.", field, owner) + hint,
      replacements: matches.map((candidate) => fieldKey(candidate, quote)),
    });
  }
  return problems;
}
