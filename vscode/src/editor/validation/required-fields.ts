import { isScalar, type YAMLMap } from "yaml";
import { reservedActionFields } from "../completion/action-fields.ts";
import type { Scope } from "../home/platform-data.ts";
import { typo, type InputFields } from "./input-schema.ts";

export const common = {
  trigger: new Set([
    "platform",
    "trigger",
    "alias",
    "id",
    "enabled",
    "variables",
    "note",
    "options",
  ]),
  condition: new Set([
    "condition",
    "alias",
    "enabled",
    "note",
    "options",
    "continue_on_error",
  ]),
};

export function usesOptions(scope: Scope, row: YAMLMap) {
  return (
    row.has("options") &&
    row.items.every(
      ({ key }) => isScalar(key) && common[scope].has(String(key.value)),
    )
  );
}

const omitted = {
  action: reservedActionFields,
  trigger: new Set(["trigger", "platform"]),
  condition: new Set(["condition"]),
};

export function requiredFields(
  scope: Scope | "action",
  fields: InputFields,
  existing: string[],
) {
  const used = new Set(existing);
  // A rename keeps the user's value. Inserting a second key would leave
  // the typo behind and make a subsequent rename create a duplicate.
  const unknown = fields.closed
    ? existing.filter(
        (key) =>
          !fields.has(key) && (scope === "action" || !common[scope].has(key)),
      )
    : [];
  const missing: string[] = [];
  for (const [id, field] of fields) {
    if (
      field.required &&
      /^[a-z_][a-z0-9_]*$/.test(id) &&
      !used.has(id) &&
      !omitted[scope].has(id) &&
      !unknown.some((key) => typo(key, id))
    )
      missing.push(id);
  }
  return missing;
}
