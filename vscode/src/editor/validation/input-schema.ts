import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";

type Scalar = string | boolean | number;

export type InputField = {
  required: boolean;
  type?: string;
  minimum?: number;
  maximum?: number;
  enum?: Scalar[];
  prefixItems?: InputField[];
  itemCount?: number;
  uncertainBounds?: boolean;
};

const types = new Set([
  "string",
  "boolean",
  "integer",
  "number",
  "array",
  "object",
]);

function numeric(value: unknown): value is number {
  return (
    typeof value === "number" && Math.abs(value) <= Number.MAX_SAFE_INTEGER
  );
}

function scalar(value: unknown): value is Scalar {
  return (
    numeric(value) ||
    typeof value === "boolean" ||
    (typeof value === "string" && !/\p{Cc}/u.test(value))
  );
}

// A constraint from one branch must never rule out a valid alternative.
function alternatives(branches: InputField[]): InputField {
  const field: InputField = { required: branches.every((b) => b.required) };
  if (branches.every((b) => b.type && b.type === branches[0].type))
    field.type = branches[0].type;
  const minimums = branches.flatMap((b) => b.minimum ?? []);
  if (minimums.length === branches.length)
    field.minimum = Math.min(...minimums);
  const maximums = branches.flatMap((b) => b.maximum ?? []);
  if (maximums.length === branches.length)
    field.maximum = Math.max(...maximums);
  if (field.minimum !== undefined || field.maximum !== undefined)
    field.uncertainBounds = true;
  if (branches.every((b) => b.enum))
    field.enum = [...new Set(branches.flatMap((b) => b.enum ?? []))];
  return field;
}

function property(schema: unknown, depth = 0): InputField {
  if (!mapping(schema) || depth > 8) return { required: false };
  const choices = schema.anyOf ?? schema.oneOf;
  const field =
    Array.isArray(choices) && choices.length && choices.length <= 256
      ? alternatives(choices.map((choice) => property(choice, depth + 1)))
      : { required: false };
  const { type, minimum, maximum } = schema;
  if (typeof type === "string" && types.has(type)) field.type = type;
  if (numeric(minimum)) field.minimum = minimum;
  if (numeric(maximum)) field.maximum = maximum;
  if (
    field.minimum !== undefined &&
    field.maximum !== undefined &&
    field.minimum > field.maximum
  ) {
    delete field.minimum;
    delete field.maximum;
  }
  if (
    (field.minimum !== undefined || field.maximum !== undefined) &&
    [
      "multipleOf",
      "exclusiveMinimum",
      "exclusiveMaximum",
      "not",
      "allOf",
      "anyOf",
      "oneOf",
      "if",
      "$ref",
    ].some((key) => Object.hasOwn(schema, key))
  )
    field.uncertainBounds = true;
  if (Array.isArray(schema.prefixItems) && schema.prefixItems.length <= 64)
    field.prefixItems = schema.prefixItems.map((item) =>
      property(item, depth + 1),
    );
  // prefixItems alone describes positions without constraining list size.
  const { minItems, maxItems } = schema;
  if (
    type === "array" &&
    typeof minItems === "number" &&
    Number.isSafeInteger(minItems) &&
    minItems >= 0 &&
    minItems === maxItems
  )
    field.itemCount = minItems;
  if (scalar(schema.const)) field.enum = [schema.const];
  else if (
    Array.isArray(schema.enum) &&
    schema.enum.length &&
    schema.enum.every(scalar)
  )
    field.enum = [...new Set(schema.enum)];
  return field;
}

export type InputFields = Map<string, InputField> & {
  closed?: true;
  choices?: Map<string, InputField>[];
  exclusivePairs?: [string, string][];
};

export function excludedFields(
  fields: InputFields,
  existing: { has(name: string): boolean },
) {
  const excluded = new Set<string>();
  for (const [a, b] of fields.exclusivePairs ?? []) {
    if (existing.has(a)) excluded.add(b);
    if (existing.has(b)) excluded.add(a);
  }
  return excluded;
}

const isPair = (value: unknown): value is [string, string] =>
  Array.isArray(value) &&
  value.length === 2 &&
  value.every((name) => typeof name === "string");

// Probatio excludes each pair with not(anyOf(required, ...)). Additional
// constraints inside the negation could make the exclusion conditional.
function exclusivePairs(allOf: unknown, fields: InputFields) {
  const pairs: [string, string][] = [];
  if (!Array.isArray(allOf) || allOf.length > 256) return pairs;
  const seen = new Set<string>();
  for (const clause of allOf) {
    if (!mapping(clause) || !mapping(clause.not)) continue;
    const excluded = clause.not;
    if (Object.keys(excluded).length !== 1) continue;
    const choices = excluded.anyOf ?? [excluded];
    if (!Array.isArray(choices) || choices.length > 256) continue;
    for (const choice of choices) {
      if (!mapping(choice) || Object.keys(choice).length !== 1) continue;
      const { required } = choice;
      if (!isPair(required)) continue;
      const [a, b] = required;
      if (a === b || !fields.has(a) || !fields.has(b)) continue;
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push([a, b]);
    }
  }
  return pairs;
}

// These names can be inserted literally into snippet bodies.
export function inputKey(name: string) {
  return /^[a-z0-9_][a-z0-9_.-]{0,127}$/i.test(name) && name !== "__proto__";
}

function closedChoice(choice: unknown, fields: Map<string, InputField>) {
  if (
    !mapping(choice) ||
    choice.type !== "object" ||
    choice.additionalProperties !== false
  )
    return false;
  const { properties, required } = choice;
  return (
    mapping(properties) &&
    Object.keys(properties).length === fields.size &&
    Object.keys(choice).every((key) =>
      ["type", "properties", "required", "additionalProperties"].includes(key),
    ) &&
    Array.isArray(required) &&
    required.length > 0 &&
    required.every(
      (id) => typeof id === "string" && inputKey(id) && fields.has(id),
    )
  );
}

export function inputFields(schema: unknown): InputFields {
  const fields: InputFields = new Map();
  if (!mapping(schema)) return fields;
  const choices = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(choices) && choices.length && choices.length <= 256) {
    const branches = choices.map(objectFields);
    // A closed object branch tells us which existing keys rule it out.
    // Keep these choices separate from unconditional validation constraints.
    if (
      choices.length > 1 &&
      choices.length <= 12 &&
      Object.keys(schema).every(
        (key) => key === "type" || key === "anyOf" || key === "oneOf",
      ) &&
      (schema.type === undefined || schema.type === "object") &&
      !("anyOf" in schema && "oneOf" in schema) &&
      choices.every((choice, i) => closedChoice(choice, branches[i]))
    )
      fields.choices = branches;
    const names = new Set(branches.flatMap((branch) => [...branch.keys()]));
    for (const name of names)
      fields.set(
        name,
        alternatives(
          branches.map((branch) => branch.get(name) ?? { required: false }),
        ),
      );
  }
  const properties = objectFields(schema);
  for (const [name, field] of properties) fields.set(name, field);
  const pairs = exclusivePairs(schema.allOf, fields);
  if (pairs.length) fields.exclusivePairs = pairs;
  // Only an explicit, complete property list can rule out an unknown key.
  if (
    schema.type === "object" &&
    schema.additionalProperties === false &&
    mapping(schema.properties) &&
    !schema.patternProperties &&
    properties.size === Object.keys(schema.properties).length
  )
    fields.closed = true;
  return fields;
}

function objectFields(schema: unknown) {
  const fields = new Map<string, InputField>();
  if (!mapping(schema) || !mapping(schema.properties)) return fields;
  const required = new Set(
    Array.isArray(schema.required) ? schema.required : [],
  );
  for (const [name, value] of Object.entries(schema.properties)) {
    if (!inputKey(name) || !mapping(value)) continue;
    fields.set(name, { ...property(value), required: required.has(name) });
  }
  return fields;
}

export function inputHint({ type, minimum, maximum }: InputField): string {
  let range = "";
  if (minimum !== undefined && maximum !== undefined)
    range = `${minimum}–${maximum}`;
  else if (minimum !== undefined) range = `≥ ${minimum}`;
  else if (maximum !== undefined) range = `≤ ${maximum}`;
  return [type, range].filter(Boolean).join(" ");
}

export function listProblem(
  { type, itemCount }: InputField,
  length: number,
): string | undefined {
  if (type !== "array" || itemCount === undefined || length === itemCount)
    return;
  return itemCount === 1
    ? t("Expected a list of exactly 1 item.")
    : t("Expected a list of exactly {0} items.", itemCount);
}

export function inputProblem(
  { minimum, maximum }: InputField,
  value: unknown,
): string | undefined {
  if (!numeric(value)) return;
  if (minimum !== undefined && maximum !== undefined) {
    if (value < minimum || value > maximum)
      return t("Expected a value between {0} and {1}.", minimum, maximum);
  } else if (minimum !== undefined && value < minimum)
    return t("Expected a value of at least {0}.", minimum);
  else if (maximum !== undefined && value > maximum)
    return t("Expected a value of at most {0}.", maximum);
  return;
}

// One insertion, deletion, substitution or adjacent transposition.
export function typo(value: string, candidate: string) {
  if (Math.abs(value.length - candidate.length) > 1) return false;
  let index = 0;
  while (index < value.length && value[index] === candidate[index]) index++;
  if (value.length > candidate.length)
    return value.slice(index + 1) === candidate.slice(index);
  if (candidate.length > value.length)
    return value.slice(index) === candidate.slice(index + 1);
  return (
    value.slice(index + 1) === candidate.slice(index + 1) ||
    (value[index] === candidate[index + 1] &&
      value[index + 1] === candidate[index] &&
      value.slice(index + 2) === candidate.slice(index + 2))
  );
}

// The choice that a value is a typing mistake away from. With two of them, there
// is no telling which one was meant.
export function onlyTypo(value: string, choices: readonly string[]) {
  const matches = choices.filter((choice) => typo(value.toLowerCase(), choice));
  return matches.length === 1 ? matches[0] : undefined;
}

// Home Assistant may coerce other literals or accept a wider form at runtime.
export function enumCorrections(field: InputField, value: string): string[] {
  const options = field.enum;
  if (
    !options ||
    options.length > 128 ||
    (field.type && field.type !== "string") ||
    !options.every(
      (option): option is string =>
        typeof option === "string" && /^[a-z_][a-z0-9_-]*$/i.test(option),
    ) ||
    options.some((option) => option.toLowerCase() === value.toLowerCase())
  )
    return [];
  return options
    .filter((option) => typo(value.toLowerCase(), option.toLowerCase()))
    .slice(0, 5);
}

export function boundary(field: InputField, value: number) {
  if (
    field.enum ||
    field.uncertainBounds ||
    (field.type && field.type !== "number" && field.type !== "integer")
  )
    return;
  const { minimum, maximum } = field;
  if (minimum !== undefined && value < minimum) {
    const lower = field.type === "integer" ? Math.ceil(minimum) : minimum;
    if (maximum === undefined || lower <= maximum) return lower;
  }
  if (maximum !== undefined && value > maximum) {
    const upper = field.type === "integer" ? Math.floor(maximum) : maximum;
    if (minimum === undefined || upper >= minimum) return upper;
  }
}
