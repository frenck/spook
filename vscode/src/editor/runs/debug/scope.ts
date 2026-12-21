import { countText, t } from "../../../i18n.ts";
import { mapping } from "../../../protocol/values.ts";
import { isSafeVariableName, visibleNumber } from "../step-changes.ts";

export type Variable = { name: string; value: string; children?: Variable[] };

// Only format values that have passed the wire checks below. Keep variable
// identifiers, entity IDs and literal values intact for inspection.
function displayValue(value: string) {
  const count = /^(\d+) (field|item)s?$/.exec(value);
  if (count && Number.isSafeInteger(Number(count[1])))
    return count[2] === "field"
      ? countText(Number(count[1]), "{0} field", "{0} fields")
      : countText(Number(count[1]), "{0} item", "{0} items");
  return /^(Null|Text hidden|Number hidden|Entity|Trigger)$/.test(value)
    ? t(value)
    : value;
}

// Accept only the bounded projection from Spook, never arbitrary trace data,
// expressions or strings (including nested payloads from other integrations).
export function currentScope(raw: unknown) {
  let remaining = 510;
  function rows(
    data: unknown,
    depth: number,
    parent?: string,
  ): Variable[] | undefined {
    if (!Array.isArray(data) || depth > 4 || data.length > remaining) return;
    remaining -= data.length;
    const result: Variable[] = [];
    for (const entry of data) {
      if (!mapping(entry)) return;
      const { name, value, children } = entry;
      if (
        typeof name !== "string" ||
        typeof value !== "string" ||
        value.length > 128
      )
        return;
      if (!(
        isSafeVariableName(name) ||
        name === "sleeping" ||
        (depth && /^(?:Field \d{1,2}|\[\d{1,2}\])$/.test(name))
      ))
        return;
      if (parent === "trigger" || parent === "this") {
        if (
          children !== undefined ||
          !(
            (name === "entity_id" && /^[a-z0-9_]+\.[a-z0-9_]+$/.test(value)) ||
            (parent === "trigger" &&
              name === "platform" &&
              /^[a-z0-9_]+$/.test(value)) ||
            (parent === "trigger" &&
              name === "idx" &&
              /^\d{1,6}$/.test(value)) ||
            (parent === "this" &&
              name === "state" &&
              /^(on|off|unknown|unavailable)$/.test(value))
          )
        )
          return;
      } else if (
        !/^(?:true|false|Null|Text hidden|Number hidden|Entity|Trigger|\d+ (?:fields?|items?))$/.test(
          value,
        )
      ) {
        const numeric = Number(value);
        if (
          !/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value) ||
          !Number.isFinite(numeric) ||
          !(
            visibleNumber(name, numeric) ||
            name === "lux" ||
            (parent === "repeat" && name === "index")
          )
        )
          return;
      }
      const variable = {
        name: name.startsWith("Field ") ? t("Field {0}", name.slice(6)) : name,
        value: displayValue(value),
      };
      if (children === undefined) result.push(variable);
      else {
        const nested = rows(children, depth + 1, name);
        if (!nested) return;
        result.push({ ...variable, children: nested });
      }
    }
    return result;
  }
  return rows(raw, 0);
}
