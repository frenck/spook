import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";

import type { Section } from "./types.ts";

const flags = ["true", "false"];
const choices = new Map([
  ["input_boolean.initial", flags],
  ["input_datetime.has_date", flags],
  ["input_datetime.has_time", flags],
  ["timer.restore", flags],
  ["counter.restore", flags],
  ["group.all", flags],
  ["customize.assumed_state", flags],
  ["customize_domain.assumed_state", flags],
  ["customize_glob.assumed_state", flags],
  ["input_number.mode", ["slider", "box"]],
  ["input_text.mode", ["text", "password"]],
]);

function options(map: YAMLMap) {
  const values = map.get("options", true);
  const items = new Map<string, string>();
  if (isSeq(values) && !values.tag)
    for (const entry of values.items) {
      if (
        !isScalar(entry) ||
        entry.tag ||
        typeof entry.value !== "string" ||
        !entry.value ||
        /[\r\n]|{{|{%/.test(entry.value)
      )
        continue;
      // Preserve plain YAML types and quote strings that were quoted in the list.
      items.set(
        entry.value,
        entry.type === "PLAIN" && /^[a-zA-Z_][\w-]*$/.test(entry.value)
          ? entry.value
          : JSON.stringify(entry.value),
      );
    }
  return Array.from(items, ([label, insert]) => ({ label, insert }));
}

export function helperValues(
  { text, node, named, domain }: Section,
  offset: number,
) {
  const line = text.lastIndexOf("\n", offset - 1) + 1;
  const match = /^ *(\w+): +(["']?)((?:[\w-][\w -]*)?)$/.exec(
    text.slice(line, offset),
  );
  if (!match || !isMap(node) || node.tag || node.flow) return;
  const [, key, quote, prefix] = match;
  const start = offset - prefix.length - quote.length;
  const field = domain + "." + key;
  const select = field === "input_select.initial";
  const values = choices.get(field);
  if (!select && !values) return;
  const body =
    named === undefined
      ? node.items.find(
          ({ value }) =>
            isMap(value) &&
            value.range &&
            value.range[0] <= start &&
            start <= value.range[2],
        )?.value
      : node;
  if (!isMap(body) || body.flow || body.tag) return;
  const pair = body.items.find(
    ({ key: k }) =>
      isScalar(k) &&
      !k.tag &&
      k.value === key &&
      k.range?.[0] === line + match[0].indexOf(key),
  );
  const value = pair?.value;
  if (!isScalar(value) || value.tag || value.anchor || !value.range) return;
  const end = offset + (quote && text[offset] === quote ? 1 : 0);
  const newline = text.indexOf("\n", end);
  const tail = text.slice(end, newline < 0 ? text.length : newline);
  if (!/^(?: +#.*| *)\r?$/.test(tail)) return;
  if (value.range[0] === value.range[1] && !quote) {
    if (start !== offset || value.range[0] < start) return;
  } else if (value.range[0] !== start || value.range[1] !== end) return;
  const items = select
    ? options(body)
    : values!.map((label) => ({ label, insert: label }));
  return { start, end, key, quote, items };
}
