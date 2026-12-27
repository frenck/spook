import { mapping } from "../../protocol/values.ts";
import { parseDraft } from "../drafts/draft.ts";

function identifier(value: string) {
  return /^[a-z0-9_]+$/.test(value) && !Object.hasOwn(Object.prototype, value);
}

function literal(value: string) {
  return !/\{[{%#]|\[\[\[|\$\(|[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(
    value,
  );
}

function safeSettings(value: unknown, depth = 0): boolean {
  if (depth > 12) return false;
  if (typeof value === "string") return literal(value);
  if (Array.isArray(value))
    return value.every((item) => safeSettings(item, depth + 1));
  if (!mapping(value)) return true;
  return Object.entries(value).every(
    ([key, item]) =>
      identifier(key) &&
      key !== "default" &&
      key !== "example" &&
      safeSettings(item, depth + 1),
  );
}

// Mirror only the metadata needed for authoring calls. Script variables,
// actions, examples and defaults stay in the document that owns them.
export function scriptDraftFields(
  text: string,
): Record<string, unknown> | undefined {
  let script;
  try {
    script = parseDraft(text, "script");
  } catch {
    // A draft that is still being typed has no fields for a moment.
    return;
  }
  if (
    !Object.keys(script).every((key) =>
      /^(alias|description|icon|trace|mode|max|max_exceeded|sequence|variables|fields)$/.test(
        key,
      ),
    ) ||
    !(Array.isArray(script.sequence)
      ? script.sequence.every(mapping)
      : mapping(script.sequence))
  )
    return;
  const { fields = {} } = script;
  if (!mapping(fields)) return;
  const result: Record<string, unknown> = {};
  for (const [id, field] of Object.entries(fields)) {
    if (
      !/^[a-z0-9_]+$/i.test(id) ||
      Object.hasOwn(Object.prototype, id) ||
      !mapping(field) ||
      !Object.keys(field).every((key) =>
        /^(name|description|advanced|default|example|required|selector)$/.test(
          key,
        ),
      )
    )
      return;
    const { required = false, selector } = field;
    if (typeof required !== "boolean") return;
    const metadata: Record<string, unknown> = { required };
    for (const key of ["name", "description"]) {
      const value = field[key];
      if (value === undefined) continue;
      if (typeof value !== "string" || !literal(value)) return;
      metadata[key] = value;
    }
    if (selector !== undefined) {
      if (
        !mapping(selector) ||
        Object.keys(selector).length !== 1 ||
        !safeSettings(selector)
      )
        return;
      const [kind, settings] = Object.entries(selector)[0];
      if (settings !== null && !mapping(settings)) return;
      metadata.selector = { [kind]: settings ?? {} };
    }
    result[id] = metadata;
  }
  return result;
}
