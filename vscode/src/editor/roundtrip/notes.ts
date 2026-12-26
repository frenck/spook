import {
  isAlias,
  isMap,
  isNode,
  isScalar,
  LineCounter,
  type Pair,
  visit,
  type YAMLMap,
} from "yaml";

import { automationSlots } from "../automations/automation-rows.ts";
import {
  conditionKeys,
  stepKeys,
  triggerKeys,
} from "../automations/step-keys.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import { lineEnd, lineStart } from "../yaml/lines.ts";
import { parseYaml } from "../yaml/parse.ts";
import { column, type Edit } from "../yaml/spans.ts";
import { yamlText } from "../yaml/write.ts";
import { looksLikeCode } from "./comment-code.ts";
import { type ManagedComment, managedComments } from "./losses.ts";

// Home Assistant drops every comment of a managed automation or script when it
// saves. It does keep a `note` with each trigger, condition, action and option
// of a choose, and a `description` with the whole. So a comment that clearly
// belongs to one of those has a place to go.

type Comment = ManagedComment & { own: boolean };

// A place Home Assistant keeps text: one key of one mapping.
type Place = {
  key: "note" | "description";
  row: YAMLMap;
  // Where its first key starts, and the column of its keys.
  start: number;
  indent: number;
  // The column and the line its first line starts at, with a dash before it.
  column: number;
  line: number;
};

export type NoteOffer = {
  place: Place;
  comments: Comment[];
  // From the first # to the end of the last line of the comment.
  start: number;
  end: number;
};

// What a step, trigger or condition is, for the ones written on one line.
const identifying = new Set([
  ...["id", "alias", "device_id", "domain", "type"],
  ...["action", "service", "event", "scene", "stop", "delay"],
  ...["wait_template", "trigger", "platform", "condition"],
]);

const rowKeys: Partial<Record<string, string[]>> = {
  step: stepKeys,
  condition: conditionKeys,
  // A list of triggers in a trigger has no room for a note.
  trigger: triggerKeys.filter((key) => key !== "triggers"),
  branch: ["conditions", "sequence"],
};

export function noteOffers(text: string, kind: DocumentKind): NoteOffer[] {
  if (kind !== "automation" && kind !== "script") return [];
  if (!text.includes("#")) return [];

  const lines = new LineCounter();
  const doc = parseYaml(text, { lineCounter: lines });
  if (doc.errors.length || !isMap(doc.contents) || doc.contents.flow) return [];

  const root = doc.contents;
  const comments = Array.from(managedComments(text), (comment) => ({
    ...comment,
    own: !text.slice(lineStart(text, comment.start), comment.start).trim(),
  }));
  const ownKeys = usedKeys(root);
  const readable = ({ comments }: { comments: Comment[] }) =>
    comments.some((comment) => /\p{L}/u.test(comment.text)) &&
    !looksLikeCode(
      comments.map((comment) => comment.text),
      ownKeys,
    );

  const found: { place: Place; comments: Comment[] }[] = [];
  const top = descriptionOffer(text, root, comments, lines);
  if (top) found.push(top);

  const places = notePlaces(text, root, kind, lines);
  const byLine = new Map(places.map((place) => [place.line, place]));
  for (const block of ownBlocks(text, comments)) {
    const place = byLine.get(block[0].line + block.length);
    // Further to the right it can just as well close what is above it.
    if (place && column(text, block[0].start) <= place.column)
      found.push({ place, comments: block });
  }
  const placeAround = innermostPlaces(places);
  for (const [index, comment] of comments.entries()) {
    if (comment.own) continue;
    // A remark that needs a second line goes on below itself. Half of it is
    // no note.
    const next = comments[index + 1];
    if (next && follows(text, comment, next)) continue;
    const place = placeOf(text, comment, placeAround);
    if (place) found.push({ place, comments: [comment] });
  }

  return found
    .filter((offer) => readable(offer) && hasRoom(text, offer, comments))
    .map(({ place, comments }) => ({
      place,
      comments,
      start: comments[0].start,
      end: comments[comments.length - 1].end,
    }))
    .sort((a, b) => a.start - b.start);
}

// The edits that move these comments to where Home Assistant keeps them. All
// offers have to come from this same text.
export function keepAsNotes(text: string, offers: NoteOffer[]): Edit[] {
  const edits: Edit[] = [];
  const byRow = new Map<YAMLMap, NoteOffer[]>();
  for (const offer of offers) {
    const { row } = offer.place;
    byRow.set(row, [...(byRow.get(row) ?? []), offer]);
  }

  for (const own of byRow.values()) {
    const { place } = own[0];
    const written = own.map(({ comments }) => plainText(comments)).join("\n");
    const kept = writtenEdit(text, place, written);
    edits.push(kept);
    if (place.key === "description") {
      // With the empty lines between the comments and what they are about.
      const start = lineStart(text, own[0].start);
      const end = lineStart(text, place.start);
      edits.push({ start, end, text: "" });
      continue;
    }
    for (const { comments } of own)
      for (const comment of comments) {
        // Behind a | the comment is inside the value that is replaced.
        if (comment.start >= kept.start && comment.end <= kept.end) continue;
        edits.push(removal(text, comment));
      }
  }
  return joined(edits);
}

function* itemRows(root: YAMLMap, kind: DocumentKind) {
  // A condition as a step is found twice: it is both.
  const seen = new Set<YAMLMap>();
  for (const [section, row] of automationSlots(root, kind)) {
    if (seen.has(row) || !rowKeys[section]?.some((key) => row.has(key)))
      continue;
    seen.add(row);
    yield row;
  }
}

function notePlaces(
  text: string,
  root: YAMLMap,
  kind: DocumentKind,
  lines: LineCounter,
) {
  const places: Place[] = [];
  for (const row of itemRows(root, kind)) {
    // Whatever goes in an anchored row shows up in every copy of it too.
    if (row.flow || row.anchor || row.tag) continue;
    const place = placeAt(text, row, "note", lines);
    if (place) places.push(place);
  }
  return places;
}

function placeAt(
  text: string,
  row: YAMLMap,
  key: Place["key"],
  lines: LineCounter,
) {
  const start = keyStart(row.items[0]);
  if (start === undefined) return;

  const lead = text.slice(lineStart(text, start), start);
  if (!/^ *(?:- +)*$/.test(lead)) return;
  const dash = lead.indexOf("-");
  return {
    key,
    row,
    start,
    indent: lead.length,
    column: dash < 0 ? lead.length : dash,
    line: lines.linePos(start).line - 1,
  };
}

// Comments at the top of the file, before anything else, describe all of it.
function descriptionOffer(
  text: string,
  root: YAMLMap,
  comments: Comment[],
  lines: LineCounter,
) {
  const place = placeAt(text, root, "description", lines);
  if (!place || root.anchor || root.tag) return;
  const first = comments.filter(({ start }) => start < place.start);
  if (!first.length || first.some(({ own }) => !own)) return;

  // A document marker or a directive ends what the comments are about.
  const before = text.slice(0, place.start);
  if (/^[^\s#]/m.test(before)) return;

  const value = pairOf(root, "description")?.pair.value;
  if (value && !(isScalar(value) && isBlank(value.value))) return;
  return { place, comments: first };
}

const isBlank = (value: unknown) =>
  value === null ||
  value === undefined ||
  (typeof value === "string" && !value.trim());

// Lines of comment below each other, with nothing between them.
function ownBlocks(text: string, comments: Comment[]) {
  const blocks: Comment[][] = [];
  for (const comment of comments) {
    if (!comment.own) continue;
    const block = blocks.at(-1);
    const above = block?.at(-1);
    if (block && above && follows(text, above, comment)) block.push(comment);
    else blocks.push([comment]);
  }
  return blocks;
}

function follows(text: string, above: Comment, comment: Comment) {
  return (
    comment.own &&
    comment.line === above.line + 1 &&
    column(text, comment.start) === column(text, above.start)
  );
}

// The innermost step, trigger, condition or option that has this line.
function placeOf(
  text: string,
  comment: Comment,
  placeAround: ReturnType<typeof innermostPlaces>,
) {
  const before = text.slice(lineStart(text, comment.start), comment.start);
  // Behind a bare dash it is about what comes next, which may be no item.
  if (/^[ -]*$/.test(before)) return;

  const at = comment.start - (before.length - before.trimEnd().length) - 1;
  return placeAround(at);
}

// Finds the innermost place around an offset. Only ask for offsets further and
// further down: it goes through the places once, for all comments together.
function innermostPlaces(places: Place[]) {
  const sorted = [...places].sort((a, b) => a.start - b.start);
  const around: Place[] = [];
  let next = 0;

  return (offset: number) => {
    while (next < sorted.length && sorted[next].start <= offset)
      around.push(sorted[next++]);
    // One place is always completely inside or outside another.
    while (around.length && offset >= (around.at(-1)!.row.range?.[1] ?? 0))
      around.pop();
    return around.at(-1);
  };
}

// Whether the place can take text, with nothing in the way.
function hasRoom(
  text: string,
  offer: { place: Place; comments: Comment[] },
  comments: Comment[],
) {
  const { row, key } = offer.place;
  const found = pairOf(row, key);
  if (!found) return true;

  const { pair, start } = found;
  const { value } = pair;
  if (isAlias(value) || !(value === null || isScalar(value))) return false;
  if (value?.anchor || value?.tag) return false;
  if (value && value.value !== null && typeof value.value !== "string")
    return false;

  // More lines would push a comment behind the value onto the last of them.
  // So that one goes first.
  const until = lineEnd(text, valueEnd(text, pair));
  let index = firstBehind(comments, start);
  for (; index < comments.length && comments[index].start < until; index++)
    if (!offer.comments.includes(comments[index])) return false;
  return true;
}

// The comments are in the order of the text, so there is no need to go through
// all of them for every item.
function firstBehind(comments: Comment[], offset: number) {
  let low = 0;
  let high = comments.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (comments[middle].start > offset) high = middle;
    else low = middle + 1;
  }
  return low;
}

function plainText(comments: Comment[]) {
  const lines: string[] = [];
  let previous: number | undefined;
  for (const { line, text } of comments) {
    if (previous !== undefined && line > previous + 1) lines.push("");
    lines.push(text.replace(/^# ?/, "").trimEnd());
    previous = line;
  }

  // What all lines are indented by says nothing. What one of them is, does.
  const margin = Math.min(
    ...lines
      .filter(Boolean)
      .map((line) => line.length - line.trimStart().length),
  );
  return lines
    .map((line) => line.slice(margin))
    .join("\n")
    .replace(/^\n+|\n+$/g, "");
}

function writtenEdit(text: string, place: Place, written: string): Edit {
  const { key, row, indent, start } = place;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const spelled = (value: string) => spelledPair(key, value, indent, eol);

  const found = pairOf(row, key);
  if (found) {
    const { pair } = found;
    const existing = isScalar(pair.value) ? pair.value.value : null;
    const before = typeof existing === "string" ? existing.trimEnd() : "";
    return {
      start: found.start,
      end: valueEnd(text, pair),
      text: spelled(before ? before + "\n" + written : written),
    };
  }

  let after: number | undefined;
  for (const item of row.items) {
    const end = valueEnd(text, item);
    if (!isScalar(item.key) || !identifying.has(String(item.key.value))) break;
    if (text.slice(keyStart(item), end).includes("\n")) break;
    after = lineEnd(text, end);
  }
  if (after !== undefined)
    return {
      start: after,
      end: after,
      text: eol + " ".repeat(indent) + spelled(written),
    };

  return {
    start,
    end: start,
    text: spelled(written) + eol + " ".repeat(indent),
  };
}

// Quoted where Home Assistant would read the text as something else.
function spelledPair(key: string, value: string, indent: number, eol: string) {
  return yamlText({ [key]: value }, { lineWidth: 0 })
    .trimEnd()
    .split("\n")
    .map((line, index) => (index && line ? " ".repeat(indent) + line : line))
    .join(eol);
}

function removal(text: string, comment: Comment): Edit {
  const start = lineStart(text, comment.start);
  const end = lineEnd(text, comment.start);
  if (!comment.own)
    return {
      start: start + text.slice(start, comment.start).trimEnd().length,
      end,
      text: "",
    };

  const next = text.indexOf("\n", end);
  return { start, end: next < 0 ? text.length : next + 1, text: "" };
}

// Edits that touch become one, so their order never matters.
function joined(edits: Edit[]) {
  const result: Edit[] = [];
  for (const edit of edits.sort((a, b) => a.start - b.start || a.end - b.end)) {
    const last = result.at(-1);
    if (last && last.end === edit.start) {
      last.end = edit.end;
      last.text += edit.text;
    } else result.push({ ...edit });
  }
  return result;
}

function usedKeys(root: YAMLMap) {
  const keys = new Set<string>();
  visit(root, {
    Pair(_, { key }) {
      if (isScalar(key) && typeof key.value === "string") keys.add(key.value);
    },
  });
  return keys;
}

function pairOf(row: YAMLMap, key: string) {
  for (const pair of row.items) {
    const start = keyStart(pair);
    if (start !== undefined && isScalar(pair.key) && pair.key.value === key)
      return { pair, start };
  }
}

function keyStart(pair: Pair | undefined) {
  return pair && isNode(pair.key) ? pair.key.range?.[0] : undefined;
}

function valueEnd(text: string, { key, value }: Pair) {
  const [start, keyEnd] = (isNode(key) && key.range) || [0, 0];
  const colon = text.indexOf(":", keyEnd) + 1;
  if (!isNode(value) || !value.range) return colon;
  const end = Math.max(colon, value.range[1]);
  return start + text.slice(start, end).trimEnd().length;
}
