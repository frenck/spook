import { isScalar, parseDocument } from "yaml";
import { fieldKey } from "../../completion/completion-items.ts";
import { integrationScopes } from "./integration-scopes.ts";
import type { Analysis } from "./types.ts";

export function integrationValues(
  text: string,
  offset: number,
  area: string,
): ReturnType<NonNullable<Analysis["values"]>> {
  const line = text.lastIndexOf("\n", offset - 1) + 1;
  const match = /^( *(?:- +)?)(\w+): +(["']?)([\w.-]*)$/.exec(
    text.slice(line, offset),
  );
  if (!match) return;
  const [, indent, key, quote, prefix] = match;
  const start = offset - quote.length - prefix.length;
  const newline = text.indexOf("\n", offset);
  const rest = text.slice(offset, newline < 0 ? text.length : newline);
  const suffix = /^[\w.-]*/.exec(rest)![0];
  const closed = quote && rest[suffix.length] === quote;
  // Only repair an unfinished quote at the end of the typed value. A
  // trailing comment or more text could still belong to the quoted string.
  if (quote && !closed && rest.trim()) return;
  const end = offset + suffix.length + (closed ? 1 : 0);
  if (!/^(?: +#.*| *)\r?$/.test(rest.slice(end - offset))) return;

  // A probe gives blank values and partially typed quotes a concrete range.
  // Match the exact pair so a lookalike key in a block scalar cannot qualify.
  const doc = parseDocument(text.slice(0, start) + "x" + text.slice(end), {
    stringKeys: true,
    resolveKnownTags: false,
    prettyErrors: false,
    logLevel: "error",
  });
  if (doc.errors.length) return;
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
