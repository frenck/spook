import { managedComments } from "../../roundtrip/losses.ts";
import { scalarOffsets } from "../../templates/decoded.ts";
import { shifted, type Span } from "../../yaml/spans.ts";
import { dottedOf, isTemplate, literalsOf, wordsOf } from "./jinja.ts";
import { isOnlyText, type Spot, variablesAt } from "./scope.ts";
import { isSecret, type Source } from "./source.ts";

// Why a place stays the way it is.
export type Why =
  // It is the name of a setting.
  | "key"
  // It is part of a longer text.
  | "part"
  // A template names it with dots, like states.light.hall.
  | "dotted"
  // Home Assistant has no variables for this template.
  | "no_variables"
  | "unreadable"
  // The same words or number, and maybe not the same thing.
  | "unsure"
  // Only people read it.
  | "text"
  | "comment";

export type Mention = Span &
  // An input takes the place of the whole value, or a variable that of a text
  // in a template.
  (
    | { how: "input" }
    | { how: "variable"; scope: "triggers" | "run" }
    | { how: "left"; why: Why; scope?: "triggers" | "run" }
  );

// What only people read, like a name or a comment, does nothing at home.
export function isInUse(mention: Mention) {
  return mention.how !== "left" || !["text", "comment"].includes(mention.why);
}

type MentionTarget = {
  kind: string;
  value: unknown;
  // Where a value is. An ID is what it is everywhere.
  places: Span[];
  // Something else here has the very same value.
  ambiguous: boolean;
  functions?: ReadonlySet<string>;
};

const within = (span: Span, { start, end }: Span) =>
  span.start >= start && span.end <= end;

// Nothing else looks like these, so the same text is the same thing.
function isUnique({ kind, value }: MentionTarget) {
  if (typeof value !== "string") return false;
  if (kind === "entity" || kind === "secret") return true;
  return kind === "device" && /^[0-9a-f]{32}$/.test(value);
}

// Every place in the text that has this, in whatever way. What an input does
// not take over is in here too, so the last page can point it out.
export function mentionsOf(
  source: Source,
  spots: Spot[],
  wanted: MentionTarget,
) {
  const { value, places } = wanted;
  const { text } = source;
  const unique = isUnique(wanted);
  const mentions: Mention[] = places.map((place) => ({
    ...place,
    how: "input",
  }));

  for (const spot of spots) {
    if (places.some((place) => within(spot, place))) continue;
    if (isTemplate(spot.node.value) && !spot.isKey && !isOnlyText(spot.keys))
      mentions.push(...inTemplate(text, spot, wanted, unique));
    else mentions.push(...inValue(text, spot, wanted, unique));
  }

  if (unique)
    for (const { start, text: comment } of managedComments(text))
      for (const at of findAll(comment, value as string))
        mentions.push({
          ...shifted(at, start),
          how: "left",
          why: "comment",
        });
  return mentions.sort((a, b) => a.start - b.start);
}

function inValue(
  text: string,
  { node, keys, isKey, start, end }: Spot,
  { kind, value }: MentionTarget,
  unique: boolean,
): Mention[] {
  const field = keys.at(-1) ?? "";
  const same = node.value === value;
  const whole = { start: isSecret(node) ? tagStart(text, start) : start, end };

  if (isKey || isOnlyText(keys)) {
    if (!unique || !findAll(String(node.value), value as string).length)
      return [];
    return [{ start, end, how: "left", why: isKey ? "key" : "text" }];
  }
  if (same) {
    const sure = unique || field === kind + "_id";
    return [
      sure
        ? { ...whole, how: "input" }
        : { ...whole, how: "left", why: "unsure" },
    ];
  }
  if (!unique || typeof node.value !== "string") return [];
  return findAll(node.value, value as string).length
    ? [{ start, end, how: "left", why: "part" }]
    : [];
}

// The tag is part of what goes.
function tagStart(text: string, start: number) {
  return text.lastIndexOf("!secret", start);
}

function inTemplate(
  text: string,
  { node, keys, start, end }: Spot,
  { kind, value, ambiguous, functions }: MentionTarget,
  unique: boolean,
): Mention[] {
  const template = node.value as string;
  const words = wordsOf(template);
  const reach = variablesAt(keys);
  const scope = reach === "none" ? undefined : reach;

  if (typeof value !== "string") {
    const same = words?.some(
      ({ kind, text }) => kind === "number" && Number(text) === value,
    );
    return same ? [{ start, end, how: "left", why: "unsure", scope }] : [];
  }

  const offsets = scalarOffsets(text, node, template);
  // Where this is in the text. A template can be written in a way that hides
  // that, and then it is somewhere in this value.
  function spanOf(at: Span): Span & { exact: boolean } {
    const from = offsets?.[at.start];
    const last = offsets?.[at.end - 1];
    if (from === undefined || last === undefined)
      return { start, end, exact: false };
    const exact =
      text.slice(from, last + 1) === template.slice(at.start, at.end);
    return { start: from, end: last + 1, exact };
  }

  const mentions: Mention[] = [];
  const done: Span[] = [];
  function leave(at: Span, why: Why) {
    const { start, end } = spanOf(at);
    done.push(at);
    mentions.push({ start, end, how: "left", why, scope });
  }

  for (const literal of literalsOf(words ?? [])) {
    if (literal.value !== value) continue;
    const { exact, ...span } = spanOf(literal);
    const sure =
      unique || (functions ? functions.has(literal.given ?? "") : !ambiguous);
    if (!sure) leave(literal, "unsure");
    else if (!scope) leave(literal, "no_variables");
    else if (!exact) leave(literal, "unreadable");
    else {
      done.push(literal);
      mentions.push({ ...span, how: "variable", scope });
    }
  }
  if (!unique) return mentions;

  if (kind === "entity")
    for (const { id, ...at } of dottedOf(words ?? []))
      if (id === value) leave(at, "dotted");
  for (const at of findAll(template, value))
    if (!done.some((known) => within(at, known)))
      leave(at, words ? "part" : "unreadable");
  return mentions;
}

// Not as a piece of a longer name: light.hall is not in light.hallway.
function findAll(text: string, value: string): Span[] {
  const spans: Span[] = [];
  for (
    let start = text.indexOf(value);
    start >= 0;
    start = text.indexOf(value, start + 1)
  ) {
    const end = start + value.length;
    const alone =
      !/[a-zA-Z0-9_]/.test(text[start - 1] ?? "") &&
      !/[a-zA-Z0-9_]/.test(text[end] ?? "");
    if (alone) spans.push({ start, end });
  }
  return spans;
}
