import { isScalar } from "yaml";

import { fieldKey } from "../../completion/completion-items.ts";
import { lineEnd, lineStart } from "../../yaml/lines.ts";
import { parseYaml } from "../../yaml/parse.ts";
import { hasIntegrations, integrationScopes } from "./integration-scopes.ts";
import type { Analysis } from "./types.ts";
import { unitValues } from "./unit-values.ts";

export function integrationValues(
  text: string,
  offset: number,
  area: string,
): ReturnType<NonNullable<Analysis["values"]>> {
  const line = lineStart(text, offset);
  const before = text.slice(line, offset);
  const match =
    /^( *(?:- +)?)(unit_of_measurement): +(["']?)([\p{L}\p{N}°%/⋅().$€¢-]*)$/u.exec(
      before,
    ) ?? /^( *(?:- +)?)(\w+): +(["']?)([\w.-]*)$/.exec(before);
  if (!match) return;
  const [, indent, key, quote, prefix] = match;
  const unit = key === "unit_of_measurement";
  if (!unit && !hasIntegrations(area)) return;
  const start = offset - quote.length - prefix.length;
  const rest = text.slice(offset, lineEnd(text, offset));
  const word = unit ? /^[\p{L}\p{N}°%/⋅().$€¢-]*/u : /^[\w.-]*/;
  const suffix = word.exec(rest)?.[0] ?? "";
  const closed = quote && rest[suffix.length] === quote;
  // Only repair an unfinished quote at the end of the typed value. A
  // trailing comment or more text could still belong to the quoted string.
  if (quote && !closed && rest.trim()) return;
  const end = offset + suffix.length + (closed ? 1 : 0);
  if (!/^(?: +#.*| *)$/.test(rest.slice(end - offset))) return;

  // A probe gives blank values and partially typed quotes a concrete range.
  // Match the exact pair so a lookalike key in a block scalar cannot qualify.
  const doc = parseYaml(text.slice(0, start) + "x" + text.slice(end), {
    resolveKnownTags: false,
  });
  if (doc.errors.length) return;
  if (unit) {
    const choices = unitValues(doc.contents, start, area);
    if (!choices) return;
    return {
      start,
      end,
      key,
      quote,
      items: choices.map((label) => ({
        label,
        insert: fieldKey(label, quote),
      })),
    };
  }
  for (const { map, schema } of integrationScopes(doc.contents, area)) {
    if (map.flow || map.tag || map.anchor || !Object.hasOwn(schema.fields, key))
      continue;
    const pair = map.items.find(
      ({ key: node }) =>
        isScalar(node) &&
        !node.tag &&
        node.value === key &&
        node.range?.[0] === line + indent.length,
    );
    const value = pair?.value;
    if (
      !isScalar(value) ||
      value.tag ||
      value.range?.[0] !== start ||
      value.range[1] !== start + 1
    )
      continue;
    const field = schema.fields[key];
    const flag = field.type === "boolean";
    const choices = flag ? ["true", "false"] : field.options;
    if (!choices?.length) return;
    const items = choices.map((label) => ({
      label,
      insert: flag ? label : fieldKey(label, quote),
    }));
    return { start, end, key, quote, items };
  }
}
