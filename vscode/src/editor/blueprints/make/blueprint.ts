import { isMap, isScalar, type Pair, type YAMLMap } from "yaml";

import { lineStart } from "../../yaml/lines.ts";
import { pairOf } from "../../yaml/plain.ts";
import type { Edit } from "../../yaml/spans.ts";
import { applyEdits } from "../../yaml/spans.ts";
import { yamlText } from "../../yaml/write.ts";
import { type Candidate, isThing } from "./candidates.ts";
import { type Details, type Input, selectorOf } from "./inputs.ts";
import type { Why } from "./mentions.ts";
import { type Source, writtenValue } from "./source.ts";

type About = { name: string; description?: string };

// A place that still has what became an input, by its line in the blueprint.
export type Left = {
  input: Input;
  line: number;
  why: Why;
  // Whether there is a variable with the value, to change the line by hand.
  variable: boolean;
};

export type NewBlueprint = {
  text: string;
  left: Left[];
  // The value each input has now.
  values: Record<string, unknown>;
  // What the added variables hold.
  variables: Map<string, string>;
  // Where something of the original is now.
  lineOf(offset: number): number;
};

// The blueprint of an automation or script. It is the same text with inputs in
// it, so its comments and its order stay.
export function makeBlueprint(
  source: Source,
  about: About,
  inputs: Input[],
  home?: Details,
): NewBlueprint | undefined {
  const { root, text } = source;
  // The name and what it is for go to the top, and an ID is of one automation.
  const moved = root.items
    .filter(({ key }) => isScalar(key) && gone.has(String(key.value)))
    .map((pair) => withoutSetting(text, pair));
  const edits = [...moved];
  const taken = new Set<number>();
  const variables = new Map<string, string>();
  const declared = { variables: [] as string[], triggers: [] as string[] };

  for (const { candidate, id } of inputs) {
    const scopes = new Set<string>();
    for (const mention of candidate.mentions) {
      const { start, end, how } = mention;
      if (how === "left") {
        // Nothing uses the variable yet. It is there to change the line by hand.
        if (byHand(mention.why) && mention.scope) scopes.add(mention.scope);
        continue;
      }
      if (taken.has(start)) continue;
      taken.add(start);
      // An ID can be the very entity that becomes an input, and it goes.
      if (moved.some((setting) => setting.start <= start && end <= setting.end))
        continue;

      const space = text[start - 1] === ":" ? " " : "";
      if (how === "variable") scopes.add(mention.scope);
      edits.push({
        start,
        end,
        text: how === "input" ? space + "!input " + id : id,
      });
    }
    if (!scopes.size) continue;
    // Home Assistant hands the variables of the triggers to the run as well.
    declared[scopes.has("triggers") ? "triggers" : "variables"].push(id);
    variables.set(id, String(candidate.value));
  }

  let added = "";
  for (const [setting, ids] of [
    ["trigger_variables", declared.triggers],
    ["variables", declared.variables],
  ] as const) {
    if (!ids.length) continue;
    const edit = declaration(text, root, setting, ids);
    if (!edit) return;
    if (typeof edit === "string") added += edit;
    else edits.push(edit);
  }

  const body = applyEdits(text, edits);
  const above = header(source, about, inputs, home) + "\n" + added;
  const blank = /^\s*\n/.exec(body)?.[0].length ?? 0;
  const whole = above + body.slice(blank).trimEnd() + "\n";

  function lineOf(offset: number) {
    // The name is on the second line now, and what it is for right after it.
    const top = moved.find(({ start, end }) => start <= offset && offset < end);
    if (top) return text.startsWith("description", top.start) ? 3 : 2;

    let at = above.length - blank + offset;
    for (const { start, end, text } of edits)
      if (start < offset) at += text.length - (Math.min(end, offset) - start);
    return whole.slice(0, Math.max(at, 0)).split("\n").length;
  }

  const left = inputs.flatMap((input) =>
    input.candidate.mentions.flatMap((mention) => {
      // Another input took its place already.
      if (mention.how !== "left" || taken.has(mention.start)) return [];
      const { start, why } = mention;
      return [
        {
          input,
          line: lineOf(start),
          why,
          variable: byHand(why) && !!mention.scope,
        },
      ];
    }),
  );
  return {
    text: whole,
    left: left.sort((a, b) => a.line - b.line),
    values: Object.fromEntries(
      inputs.map(({ id, candidate }) => [id, candidate.value]),
    ),
    variables,
    lineOf,
  };
}

const gone = new Set(["id", "alias", "description"]);

// Templates that need another way of writing, not only another word.
function byHand(why: Why) {
  return why === "part" || why === "dotted" || why === "unreadable";
}

function header(
  { kind }: Source,
  { name, description }: About,
  inputs: Input[],
  home?: Details,
) {
  const input = Object.fromEntries(
    inputs.map(({ id, name, candidate }) => [
      id,
      {
        name,
        selector: selectorOf(candidate, home),
        ...(hasDefault(candidate) && {
          default: writtenValue(candidate.value),
        }),
      },
    ]),
  );
  const blueprint = {
    name,
    ...(description && { description }),
    domain: kind,
    ...(inputs.length && { input }),
  };
  return yamlText(
    { blueprint },
    { lineWidth: 0, nullStr: "", aliasDuplicateObjects: false },
  );
}

// The next home has other entities, and a password stays in this one.
function hasDefault({ kind }: Candidate) {
  return !isThing(kind) && kind !== "secret";
}

// A comment behind it stays.
function withoutSetting(text: string, { key, value }: Pair): Edit {
  const [start, afterKey] = (key as { range: [number, number, number] }).range;
  const range = (value as { range?: [number, number, number] } | null)?.range;
  let end = Math.max(range?.[1] ?? 0, afterKey + 1);
  // Text over several lines has its last line break already.
  if (text[end - 1] === "\n") return { start, end, text: "" };

  const newline = text.indexOf("\n", end);
  const nextLine = newline < 0 ? text.length : newline + 1;
  const comment = text.slice(end, nextLine).indexOf("#");
  end = comment < 0 ? nextLine : end + comment;
  return { start, end, text: "" };
}

// The new variables come first, so the ones after them can use them. Text when
// there are none yet: that goes above everything else.
function declaration(
  text: string,
  root: YAMLMap,
  setting: string,
  ids: string[],
): Edit | string | undefined {
  const lines = (indent: string) =>
    ids.map((id) => `${indent}${id}: !input ${id}\n`).join("");
  const pair = pairOf(root, setting);
  if (!pair) return `${setting}:\n${lines("  ")}`;

  const { value } = pair;
  const [, afterKey] = (pair.key as { range: [number, number, number] }).range;
  if (isMap(value) && value.flow && value.range) {
    const start = value.range[0] + 1;
    const written = ids.map((id) => `${id}: !input ${id}`).join(", ");
    const end = value.items.length ? start : value.range[1] - 1;
    return {
      start,
      end,
      text: value.items.length ? written + ", " : written,
    };
  }

  const empty = !value || (isScalar(value) && value.value === null);
  const first = isMap(value) && value.items[0]?.key;
  if (!empty && !(isScalar(first) && first.range)) return;
  const line = text.indexOf("\n", afterKey);
  const start = line < 0 ? text.length : line + 1;
  const indent =
    isScalar(first) && first.range
      ? text.slice(lineStart(text, first.range[0]), first.range[0])
      : "  ";
  return { start, end: start, text: (line < 0 ? "\n" : "") + lines(indent) };
}
