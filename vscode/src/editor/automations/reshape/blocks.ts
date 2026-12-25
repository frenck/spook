import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";

import { rowLines, type Rows, rowsAtIndent } from "../../yaml/selected-rows.ts";
import type { Reshaped } from "./plan.ts";

const settings = ["alias", "note", "enabled", "continue_on_error"];

function pair(row: YAMLMap, name: string) {
  return row.items.find(({ key }) => isScalar(key) && key.value === name);
}

function only(row: YAMLMap, names: string[]) {
  return row.items.every(
    ({ key }) => isScalar(key) && names.includes(String(key.value)),
  );
}

// A key with its list, moved to another place and maybe another name.
function placed(text: string, name: string, list: unknown, indent: number) {
  const lead = " ".repeat(indent) + name + ":";
  if (isScalar(list) && typeof list.value === "string" && list.range) {
    // A template on one line is a condition as well.
    const written = text.slice(list.range[0], list.range[1]);
    return /^["'][^\n]*["']$/.test(written)
      ? [lead + " " + written]
      : undefined;
  }
  if (isSeq(list) && !list.items.length) return [lead + " []"];
  const lines = rowsAtIndent(text, list, indent + 2);
  return lines && [lead, ...lines];
}

// The alias of a block and whether it is switched off stay with it.
function kept(text: string, row: YAMLMap, indent: number) {
  const lines: string[] = [];
  for (const { key, value } of row.items) {
    if (!isScalar(key) || !settings.includes(String(key.value))) continue;
    if (!isScalar(value) || !value.range || !key.range) return;
    const written = text.slice(key.range[0], value.range[1]);
    if (written.includes("\n")) return;
    lines.push(" ".repeat(indent) + written);
  }
  return lines;
}

function comments(text: string) {
  return text.split("#").length;
}

function reshaped(
  text: string,
  { start, end, indent }: Rows,
  lines: string[],
): Reshaped | undefined {
  const [first, ...rest] = lines;
  const head = [" ".repeat(indent) + "- " + first.trimStart(), ...rest].join(
    "\n",
  );
  // A comment on a line that is gone now has nowhere to go.
  if (comments(head) !== comments(text.slice(start, end))) return;
  return { start, end, head };
}

// if / then / else as a choose, where an "else if" becomes an option too.
export function asChoose(text: string, rows: Rows): Reshaped | undefined {
  const [row] = rows.rows;
  if (rows.rows.length !== 1 || !row.has("if") || !row.has("then")) return;
  if (!only(row, ["if", "then", "else", ...settings])) return;
  const { indent } = rows;
  const lines = kept(text, row, indent + 2);
  if (!lines) return;
  lines.push(" ".repeat(indent + 2) + "choose:");

  let block: YAMLMap | undefined = row;
  let last: unknown;
  while (block) {
    const conditions = placed(
      text,
      "conditions",
      block.get("if", true),
      indent + 6,
    );
    const steps = placed(text, "sequence", block.get("then", true), indent + 6);
    if (!conditions || !steps) return;
    const [first, ...others] = conditions;
    lines.push(
      " ".repeat(indent + 4) + "- " + first.trimStart(),
      ...others,
      ...steps,
    );

    last = block.get("else", true);
    const next: unknown =
      isSeq(last) && last.items.length === 1 ? last.items[0] : undefined;
    block =
      isMap(next) &&
      next.has("if") &&
      next.has("then") &&
      only(next, ["if", "then", "else"])
        ? next
        : undefined;
  }
  if (last) {
    const otherwise = placed(text, "default", last, indent + 2);
    if (!otherwise) return;
    lines.push(...otherwise);
  }
  return reshaped(text, rows, lines);
}

// A choose with one option is an if.
export function asIf(text: string, rows: Rows): Reshaped | undefined {
  const [row] = rows.rows;
  if (rows.rows.length !== 1 || !only(row, ["choose", "default", ...settings]))
    return;
  const options = row.get("choose", true);
  if (!isSeq(options) || options.items.length !== 1) return;
  const [option] = options.items;
  if (!isMap(option) || option.items.length !== 2) return;

  const indent = rows.indent + 2;
  const lines = kept(text, row, indent);
  const conditions = placed(text, "if", option.get("conditions", true), indent);
  const steps = placed(text, "then", option.get("sequence", true), indent);
  if (!lines || !conditions || !steps) return;
  lines.push(...conditions, ...steps);
  if (row.has("default")) {
    const otherwise = placed(text, "else", row.get("default", true), indent);
    if (!otherwise) return;
    lines.push(...otherwise);
  }
  return reshaped(text, rows, lines);
}

// The last branch of an if or a choose, for when nothing else fits.
export function addOtherwise(rows: Rows): Reshaped | undefined {
  const [row] = rows.rows;
  if (rows.rows.length !== 1) return;
  const key = row.has("choose") ? "default" : row.has("if") ? "else" : "";
  if (!key || row.has(key)) return;
  const lead = "\n" + " ".repeat(rows.indent + 2);
  return {
    start: rows.end,
    end: rows.end,
    head: lead + key + ":" + lead + "  - ",
    tail: "",
    suggest: true,
  };
}

// One more option in a choose, starting with its condition.
export function addOption(text: string, rows: Rows): Reshaped | undefined {
  const [row] = rows.rows;
  if (rows.rows.length !== 1) return;
  const options = pair(row, "choose")?.value;
  if (!isSeq(options) || options.flow || options.anchor) return;
  const last = rowLines(text, options.items.at(-1));
  if (!last) return;
  const indent = text.slice(last.start, last.end).indexOf("-");
  const lead = "\n" + " ".repeat(indent);
  return {
    start: last.end,
    end: last.end,
    head: lead + "- conditions:" + lead + "    - ",
    tail: lead + "  sequence: []",
    suggest: true,
  };
}
