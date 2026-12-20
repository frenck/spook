import {
  isAlias,
  isMap,
  isNode,
  isScalar,
  isSeq,
  parseDocument,
  type YAMLMap,
} from "yaml";
import type { Analysis, Section } from "./types.ts";

const vocabulary = {
  lists: "Define named slot lists referenced as {list_name}.",
  expansion_rules: "Define reusable phrases referenced as <rule_name>.",
};
const keys = {
  root: {
    language: "Language code for these sentences, such as en.",
    intents: "Group sentence templates by the intent they trigger.",
    ...vocabulary,
    skip_words: "Words Assist can ignore when matching a sentence.",
    settings: "Configure how Assist matches sentences.",
  },
  settings: { ignore_whitespace: "Match sentences without requiring spaces." },
  intent: { data: "List groups of sentences with their slots and context." },
  group: {
    sentences: "List spoken phrases. Use [optional words] or (one|another).",
    slots: "Supply fixed slot values when a sentence matches.",
    response: "Select a response by name.",
    requires_context: "Require matching context, such as a particular domain.",
    excludes_context: "Reject matches with this context.",
    required_keywords: "Require at least one of these keywords to match.",
    inferred_domain:
      "Set the domain for a group command without a name, such as light for “turn on the lights”.",
    name_domains:
      "List the domains that {name} can refer to in these sentences.",
    metadata: "Pass extra information with a match.",
    ...vocabulary,
  },
  list: {
    values: "List phrases or map spoken input to slot values with in and out.",
    range: "Match numbers using from and to as inclusive integer bounds.",
    wildcard: "Set to true to capture free text.",
  },
  value: {
    in: "Match a spoken phrase or a template such as (bright|brightest).",
    out: "Pass this value to the intent instead of the spoken phrase.",
    context: "Add context when this phrase matches.",
    metadata: "Attach information to this match.",
  },
  range: {
    from: "First integer to match.",
    to: "Last integer to match.",
    step: "Positive increment between integers. Defaults to 1.",
    type: "Use number, percentage or temperature. Defaults to number.",
    fractions:
      "Use halves for 0.5 increments or tenths for 0.1 increments after each integer.",
    multiplier: "Multiply the matched number by this factor.",
    digits:
      "Accept digits such as 12. Enabled by default. Keep digits or words enabled.",
    words:
      "Accept words such as twelve. Enabled by default. Keep digits or words enabled.",
    words_language: "Language code for spelling out numbers.",
  },
};
const names = {
  intents: "Intent",
  lists: "Slot list",
  expansion_rules: "Expansion rule",
};
type Kind = keyof typeof keys | keyof typeof names;

// Restrict traversal to the sentence grammar. Slot values and metadata are arbitrary.
function* mappings(
  node: unknown,
  kind: Kind = "root",
): Generator<[YAMLMap, Kind]> {
  if (!isMap(node)) return;
  yield [node, kind];
  if (kind === "root" || kind === "group") {
    for (const key of ["lists", "expansion_rules"] as const)
      yield* mappings(node.get(key, true), key);
    if (kind === "root") {
      yield* mappings(node.get("intents", true), "intents");
      yield* mappings(node.get("settings", true), "settings");
    }
  } else if (kind === "intents" || kind === "lists") {
    for (const { value } of node.items)
      yield* mappings(value, kind === "intents" ? "intent" : "list");
  } else if (kind === "intent" || kind === "list") {
    if (kind === "list") yield* mappings(node.get("range", true), "range");
    const rows = node.get(kind === "intent" ? "data" : "values", true);
    if (isSeq(rows))
      for (const row of rows.items)
        yield* mappings(row, kind === "intent" ? "group" : "value");
  }
}

function suggest(text: string, offset: number) {
  const match = /^( *(?:- +)?)(\w*)$/.exec(
    text.slice(text.lastIndexOf("\n", offset - 1) + 1, offset),
  );
  if (!match) return [];
  // Give an unfinished key a real position in the tree, even on a blank line.
  const start = offset - match[2].length;
  const tail = text.slice(offset).replace(/^\w*/, "");
  const source =
    text.slice(0, start) + "key" + (tail.startsWith(":") ? "" : ": ") + tail;
  const root = parseDocument(source, {
    stringKeys: true,
    logLevel: "error",
  }).contents;
  for (const [map, kind] of mappings(root)) {
    if (kind === "intents" || kind === "lists" || kind === "expansion_rules")
      continue;
    if (
      map.items.some(({ key }) => isScalar(key) && key.range?.[0] === start)
    ) {
      // Hassil reads values first, then range, then wildcard. Offering a
      // second kind can silently replace the intended match.
      if (kind === "list" && Object.keys(keys.list).some((key) => map.has(key)))
        return [];
      return Object.entries(keys[kind])
        .filter(([key]) => !map.has(key))
        .map(([key, description]) => ({ key, description }));
    }
  }
  return [];
}

export function sentences({ node, text }: Section): Analysis {
  const result: Analysis = {
    fields: [],
    symbols: [],
    issues: [],
    suggestions: (offset) => suggest(text, offset),
  };
  function issue(at: unknown, message: string) {
    if (isNode(at) && at.range)
      result.issues.push({ start: at.range[0], end: at.range[1], message });
  }
  for (const [map, kind] of mappings(node)) {
    if (kind === "group" && !map.has("sentences") && !map.has("<<"))
      issue(
        map.items[0]?.key ?? map,
        "Add sentences to this intent data group.",
      );
    for (const { key, value } of map.items) {
      if (!isScalar(key) || !key.range || typeof key.value !== "string")
        continue;
      const label = key.value;
      const field = { label, start: key.range[0], end: key.range[1] };
      if (
        kind === "intents" ||
        kind === "lists" ||
        kind === "expansion_rules"
      ) {
        result.symbols.push({ ...field, detail: names[kind] });
        if (kind !== "intents" && /^[\p{L}\p{M}\p{N}_-]+$/u.test(label)) {
          const description =
            kind === "expansion_rules"
              ? `Use <${label}> to expand this phrase in a sentence.`
              : `Use {${label}} to match this slot list, or {${label}:slot} to give the result a different slot name.`;
          result.fields.push({ ...field, description });
        }
        continue;
      }
      const descriptions: Record<string, string> = keys[kind];
      if (Object.hasOwn(descriptions, label))
        result.fields.push({ ...field, description: descriptions[label] });
      if (
        (kind === "intent" && label === "data") ||
        (kind === "group" && label === "sentences")
      ) {
        if (!isSeq(value) && !isAlias(value))
          issue(key, `Use a list for ${label}.`);
        if (label === "data" && isSeq(value))
          for (const group of value.items)
            if (!isMap(group) && !isAlias(group))
              issue(
                group,
                "Use a mapping with sentences for each intent data group.",
              );
        if (label === "sentences" && isSeq(value))
          for (const phrase of value.items)
            if (
              !isAlias(phrase) &&
              (!isScalar(phrase) || typeof phrase.value !== "string")
            )
              issue(
                phrase,
                "Write the sentence as text. Quote templates starting with a slot.",
              );
      }
      if (
        kind === "list" &&
        label === "range" &&
        !isMap(value) &&
        !isAlias(value)
      )
        issue(key, "Use a mapping with from and to for the number range.");
      if (
        kind === "list" &&
        label === "range" &&
        isMap(value) &&
        !value.has("<<")
      ) {
        function integer(range: YAMLMap, name: string) {
          const field = range.get(name, true);
          if (!range.has(name)) {
            if (name !== "step") issue(key, `Add ${name} to the number range.`);
          } else if (
            isScalar(field) &&
            /^[+-]?\d+$/.test(String(field.value))
          ) {
            return Number(field.value);
          } else if (!isAlias(field)) {
            issue(field, `Use an integer for ${name}.`);
          }
          return undefined;
        }
        const from = integer(value, "from");
        const to = integer(value, "to");
        const step = integer(value, "step");
        if (from !== undefined && to !== undefined && from > to)
          issue(
            value.get("to", true),
            "The range must end at or above its start.",
          );
        if (step !== undefined && step <= 0)
          issue(value.get("step", true), "Use a positive step.");
        if (value.get("digits") === false && value.get("words") === false)
          issue(key, "Enable digits, words or both.");
      }
    }
  }
  result.symbols.sort((a, b) => a.start - b.start);
  return result;
}
