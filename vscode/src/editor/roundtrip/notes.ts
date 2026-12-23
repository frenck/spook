import {
  isAlias,
  isMap,
  isNode,
  isScalar,
  parseDocument,
  visit,
  type Pair,
  type YAMLMap,
} from "yaml";
import { automationSlots } from "../automations/automation-rows.ts";
import {
  conditionKeys,
  stepKeys,
  triggerKeys,
} from "../automations/step-keys.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import { yamlText } from "../yaml/write.ts";
import { looksLikeCode } from "./comment-code.ts";
import { managedComments, type ManagedComment } from "./losses.ts";

// Home Assistant drops every comment of a managed automation or script when it
// saves. It does keep a `note` with each trigger, condition, action and option
// of a choose, and a `description` with the whole. So a comment that clearly
// belongs to one of those has a place to go.

type Edit = { start: number; end: number; text: string };
type Comment = ManagedComment & { own: boolean };

// A place Home Assistant keeps text: one key of one mapping.
type Place = {
  key: "note" | "description";
  row: YAMLMap;
  // The column of its keys, and where its first line starts.
  indent: number;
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

  const doc = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    logLevel: "error",
  });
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
  const top = descriptionOffer(text, root, comments);
  if (top) found.push(top);

  const places = notePlaces(text, root, kind);
  const byLine = new Map(places.map((place) => [place.line, place]));
  for (const block of ownBlocks(text, comments)) {
    const place = byLine.get(block[0].line + block.length);
    // Further to the right it can just as well close what is above it.
    if (place && column(text, block[0].start) <= place.column)
      found.push({ place, comments: block });
  }
  for (const [index, comment] of comments.entries()) {
    if (comment.own) continue;
    // A remark that needs a second line goes on below itself. Half of it is
    // no note.
    const next = comments[index + 1];
    if (next && follows(text, comment, next)) continue;
    const place = placeOf(text, comment, places);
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
      const end = lineStart(text, keyStart(place.row.items[0])!);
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

export function applied(text: string, edits: Edit[]) {
  let result = "",
    end = 0;
  for (const edit of edits) {
    result += text.slice(end, edit.start) + edit.text;
    end = edit.end;
  }
  return result + text.slice(end);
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

function notePlaces(text: string, root: YAMLMap, kind: DocumentKind) {
  const places: Place[] = [];
  for (const row of itemRows(root, kind)) {
    // Whatever goes in an anchored row shows up in every copy of it too.
    if (row.flow || row.anchor || row.tag) continue;
    const place = placeAt(text, row, "note");
    if (place) places.push(place);
  }
  return places;
}

function placeAt(text: string, row: YAMLMap, key: Place["key"]) {
  const start = keyStart(row.items[0]);
  if (start === undefined) return;

  const lead = text.slice(lineStart(text, start), start);
  if (!/^ *(?:- +)*$/.test(lead)) return;
  const dash = lead.indexOf("-");
  return {
    key,
    row,
    indent: lead.length,
    column: dash < 0 ? lead.length : dash,
    line: lineNumber(text, start),
  };
}

// Comments at the top of the file, before anything else, describe all of it.
function descriptionOffer(text: string, root: YAMLMap, comments: Comment[]) {
  const place = placeAt(text, root, "description");
  if (!place || root.anchor || root.tag) return;
  const first = comments.filter(
    ({ start }) => start < keyStart(root.items[0])!,
  );
  if (!first.length || first.some(({ own }) => !own)) return;

  // A document marker or a directive ends what the comments are about.
  const before = text.slice(0, keyStart(root.items[0]));
  if (/^[^\s#]/m.test(before)) return;

  const pair = pairOf(root, "description");
  const value = pair?.value;
  if (value && (!isScalar(value) || String(value.value ?? "").trim())) return;
  return { place, comments: first };
}

// Lines of comment below each other, with nothing between them.
function ownBlocks(text: string, comments: Comment[]) {
  const blocks: Comment[][] = [];
  for (const comment of comments) {
    if (!comment.own) continue;
    const block = blocks.at(-1);
    const above = block?.at(-1);
    if (above && follows(text, above, comment)) block!.push(comment);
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
function placeOf(text: string, comment: Comment, places: Place[]) {
  const before = text.slice(lineStart(text, comment.start), comment.start);
  // Behind a bare dash it is about what comes next, which may be no item.
  if (/^[ -]*$/.test(before)) return;

  const at = comment.start - (before.length - before.trimEnd().length) - 1;
  let found: Place | undefined;
  for (const place of places) {
    const { range } = place.row;
    const start = keyStart(place.row.items[0])!;
    if (!range || at < start || at >= range[1]) continue;
    if (!found || start >= keyStart(found.row.items[0])!) found = place;
  }
  return found;
}

// Whether the place can take text, with nothing in the way.
function hasRoom(
  text: string,
  offer: { place: Place; comments: Comment[] },
  comments: Comment[],
) {
  const { row, key } = offer.place;
  const pair = pairOf(row, key);
  if (!pair) return true;

  const { value } = pair;
  if (isAlias(value) || !(value === null || isScalar(value))) return false;
  if (value?.anchor || value?.tag) return false;
  if (value && value.value !== null && typeof value.value !== "string")
    return false;

  // More lines would push a comment behind the value onto the last of them.
  // So that one goes first.
  const start = keyStart(pair)!;
  const until = lineEnd(text, valueEnd(text, pair));
  const behind = comments.filter(
    (comment) => comment.start > start && comment.start < until,
  );
  return behind.every((comment) => offer.comments.includes(comment));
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
  const { key, row, indent } = place;
  const spelled = (value: string) =>
    spelledPair(key, value, indent, text.includes("\r\n") ? "\r\n" : "\n");

  const pair = pairOf(row, key);
  if (pair) {
    const existing = isScalar(pair.value) ? pair.value.value : null;
    const before = typeof existing === "string" ? existing.trimEnd() : "";
    return {
      start: keyStart(pair)!,
      end: valueEnd(text, pair),
      text: spelled(before ? before + "\n" + written : written),
    };
  }

  const eol = text.includes("\r\n") ? "\r\n" : "\n";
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

  const start = keyStart(row.items[0])!;
  return {
    start,
    end: start,
    text: spelled(written) + eol + " ".repeat(indent),
  };
}

// Quoted where Home Assistant would read the text as something else.
function spelledPair(key: string, value: string, indent: number, eol: string) {
  return yamlText({ [key]: value }, { lineWidth: 0, compat: "yaml-1.1" })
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
  return row.items.find((pair) => isScalar(pair.key) && pair.key.value === key);
}

function keyStart(pair: Pair | undefined) {
  return pair && isNode(pair.key) ? pair.key.range?.[0] : undefined;
}

function valueEnd(text: string, { key, value }: Pair) {
  const start = isNode(key) ? key.range![0] : 0;
  const colon = text.indexOf(":", isNode(key) ? key.range![1] : 0) + 1;
  if (!isNode(value) || !value.range) return colon;
  const end = Math.max(colon, value.range[1]);
  return start + text.slice(start, end).trimEnd().length;
}

function lineStart(text: string, offset: number) {
  return text.lastIndexOf("\n", offset - 1) + 1;
}

function lineEnd(text: string, offset: number) {
  const end = text.indexOf("\n", offset);
  if (end < 0) return text.length;
  return text[end - 1] === "\r" ? end - 1 : end;
}

function lineNumber(text: string, offset: number) {
  return text.slice(0, offset).split("\n").length - 1;
}

function column(text: string, offset: number) {
  return offset - lineStart(text, offset);
}
