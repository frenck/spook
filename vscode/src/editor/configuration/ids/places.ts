import {
  isCollection,
  isMap,
  isPair,
  isScalar,
  type Node,
  type Pair,
  type Scalar,
  visit,
  type YAMLMap,
} from "yaml";

import { lineBreakOf, lineEnd, lineStart } from "../../yaml/lines.ts";
import { pairOf, plainMap } from "../../yaml/plain.ts";
import { column, type Edit, type Span } from "../../yaml/spans.ts";
import { atKey } from "../authoring/cursor.ts";
import {
  cachedAnalysis,
  type ConfigurationDocument,
  configurationYaml,
  inProtectedYaml,
  isUnreadable,
} from "../sections.ts";
import { type IdOwner, idOwners } from "./owners.ts";
import { provenPlaces } from "./proof.ts";

// An edit that writes an ID, and what should have it then.
export type IdPlace = {
  id: string;
  edit: Edit;
  // The value that becomes the ID, or what gets a key with the ID behind it.
  node: Node;
  key?: IdOwner["key"];
  // The key of which a part was typed, and that the new one takes the place of.
  replaced?: Pair;
};

type Entry = { map: YAMLMap; pair: Pair<Scalar, unknown> };

const lineBreaks = cachedAnalysis((doc) => lineBreakOf(doc.getText()));

// What is inside an anchor counts for every alias of it, and an ID is for one.
function isShared(doc: ConfigurationDocument, { range }: Node) {
  return !range || inProtectedYaml(doc, range[0], range[0] + 1);
}

// Where the text of a value is, without its quotes.
function insideValue({ range, type, tag, anchor }: Scalar): Span | undefined {
  if (!range || tag || anchor) return;
  const [start, end] = range;
  if (type === "PLAIN") return { start, end };
  if (type === "QUOTE_SINGLE" || type === "QUOTE_DOUBLE")
    return { start: start + 1, end: end - 1 };
}

// Fills in a value that is still empty.
function filled(
  doc: ConfigurationDocument,
  { key, value }: Pair<Scalar, unknown>,
  id: string,
): IdPlace | undefined {
  if (!isScalar(value) || value.source || isShared(doc, key)) return;
  const inside = insideValue(value);
  if (!inside) return;

  const text = doc.getText();
  let { start } = inside;
  // Without a space in front of it, a comment is a part of the value.
  if (text[start] === "#") start--;
  const space = text[start - 1] === ":" ? " " : "";
  return {
    id,
    edit: { start, end: start, text: space + id },
    node: value,
  };
}

// The place for the ID of an owner: behind its empty key, or else on a new line
// in front of its other keys.
export function ownPlace(
  doc: ConfigurationDocument,
  { node, key, onlyWhenAsked }: IdOwner,
  id: string,
): IdPlace | undefined {
  if (!isMap(node)) return;
  const pair = pairOf(node, key);
  if (pair) return filled(doc, pair, id);
  if (onlyWhenAsked || !plainMap(node) || node.flow || !node.range) return;
  if (isShared(doc, node)) return;

  const [start] = node.range;
  const indent = " ".repeat(column(doc.getText(), start));
  const text = key + ": " + id + lineBreaks(doc) + indent;
  return { id, edit: { start, end: start, text }, node, key };
}

// The same at the cursor, on a line with nothing on it yet but a dash or a part
// of a key.
function placeOnLine(
  doc: ConfigurationDocument,
  offset: number,
  area: string | undefined,
  id: string,
): (IdPlace & { owner: IdOwner }) | undefined {
  const text = doc.getText();
  const line = text.slice(lineStart(text, offset), offset);
  const typed = /^ *(?:- +)?(\w*)$/.exec(line)?.[1];
  if (typed === undefined) return;
  if (!/^ *(?:#.*)?$/.test(text.slice(offset, lineEnd(text, offset)))) return;

  const owner = idOwners(doc, area).find(({ node }) =>
    atKey(text, offset, node),
  );
  if (!owner) return;
  const { node, key } = owner;
  if (isMap(node) && (node.has(key) || !plainMap(node))) return;
  if (isShared(doc, node)) return;

  const start = offset - typed.length;
  return {
    id,
    edit: { start, end: offset, text: key + ": " + id },
    node,
    key,
    replaced:
      typed && isMap(node)
        ? node.items.find(
            ({ key }) => isScalar(key) && key.range?.[0] === start,
          )
        : undefined,
    owner,
  };
}

// The key for an ID, when that is what can be typed here.
export function idKeyAt(
  doc: ConfigurationDocument,
  offset: number,
  area: string | undefined,
) {
  const place = placeOnLine(doc, offset, area, "a");
  if (place && provenPlaces(doc, [place]).length) return place.key;
}

// The key on this line that the cursor is on, or behind.
function entryAt(doc: ConfigurationDocument, offset: number) {
  const text = doc.getText();
  const start = lineStart(text, offset);
  const end = lineEnd(text, offset);
  let found: Entry | undefined;

  visit(configurationYaml(doc), {
    Collection(_, { range, flow }) {
      if (!range || range[2] < start || range[0] > end) return visit.SKIP;
      if (flow && (offset <= range[0] || offset >= range[1])) return visit.SKIP;
    },
    Pair(_, pair, path) {
      const { key } = pair;
      const map = path.at(-1);
      if (!isMap(map) || !isScalar(key) || !key.range) return;
      const [first] = key.range;
      if (first < start || first > end) return;
      // In front of all keys, it is about the first one.
      if (!found || first <= offset)
        found = { map, pair: pair as Entry["pair"] };
    },
  });
  return found;
}

const isIdKey = (name: unknown) => name === "id" || name === "unique_id";

// Whether the value of this key can be a new ID. Most keys that end in `id`
// refer to something else, and the `id` of a trigger is a name.
function takesId(
  doc: ConfigurationDocument,
  { map, pair }: Entry,
  area: string | undefined,
) {
  const name = pair.key.value;
  if (name === "webhook_id") return true;
  // Spook does not know what is in a file that no other file includes.
  if (name === "unique_id" && !area) return true;
  return idOwners(doc, area).some(
    ({ node, key }) => node === map && key === name,
  );
}

// What to type for a new ID, instead of one that somebody makes up.
export const idWord = "uuid";

// The empty value that the cursor is on, or one with the start of that word.
export function valuePlace(
  doc: ConfigurationDocument,
  offset: number,
  area: string | undefined,
  id: string,
): IdPlace | undefined {
  const text = doc.getText();
  // Most of what is typed is no ID, and then the file can stay unread.
  if (!/id["']? *:/.test(text.slice(lineStart(text, offset), offset))) return;

  const entry = entryAt(doc, offset);
  if (!entry || entry.pair.key.value === "webhook_id") return;
  if (!takesId(doc, entry, area)) return;
  const { key, value } = entry.pair;
  const empty = filled(doc, entry.pair, id);
  if (empty)
    return empty.edit.start === offset
      ? provenPlaces(doc, [empty])[0]
      : undefined;

  if (!isScalar(value) || isShared(doc, key)) return;
  const inside = insideValue(value);
  if (inside?.end !== offset) return;
  if (!idWord.startsWith(text.slice(inside.start, offset))) return;
  const place = { id, edit: { ...inside, text: id }, node: value };
  return provenPlaces(doc, [place])[0];
}

// A selection inside one value. Somebody who selects the name of a trigger does
// not mean to lose it.
function selectedPlace(
  doc: ConfigurationDocument,
  { start, end }: Span,
  area: string | undefined,
  id: string,
): IdPlace | undefined {
  let found: IdPlace | undefined;
  visit(configurationYaml(doc), {
    Scalar(position, node, path) {
      if (position === "key" || !node.range || node.tag || node.anchor) return;
      if (start < node.range[0] || end > node.range[1]) return;

      const pair = path.filter((parent) => isPair(parent)).at(-1);
      const map = pair && path[path.indexOf(pair) - 1];
      const isId =
        isPair(pair) && isScalar(pair.key) && isIdKey(pair.key.value);
      const isFree =
        !isId ||
        (isMap(map) &&
          takesId(doc, { map, pair: pair as Entry["pair"] }, area));
      if (isFree && !isShared(doc, node))
        found = { id, edit: { start, end, text: id }, node };
      return visit.BREAK;
    },
  });
  return found;
}

function placeAt(
  doc: ConfigurationDocument,
  { start, end }: Span,
  area: string | undefined,
  id: string,
): IdPlace | undefined {
  if (start < end) return selectedPlace(doc, { start, end }, area, id);

  const entry = entryAt(doc, start);
  if (!entry) {
    const place = placeOnLine(doc, start, area, id);
    const isBlank = place?.edit.start === start;
    return isBlank && !place.owner.onlyWhenAsked ? place : undefined;
  }
  const isValue = takesId(doc, entry, area);
  const { key, value } = entry.pair;
  if (isIdKey(key.value) && !isValue) return;
  // A list or a mapping on one line can hold something else, like a trigger.
  if (
    isCollection(value) &&
    value.flow &&
    value.range &&
    value.range[0] < start &&
    start < value.range[1]
  )
    return;

  const owner = idOwners(doc, area).find(({ node }) => node === entry.map);
  if (owner) return ownPlace(doc, owner, id);
  if (isValue) return filled(doc, entry.pair, id);
}

// Where new IDs go for these cursors and selections. Two of them can be on the
// same thing, and it takes one ID. There is none where a name belongs, or where
// something is already.
export function idPlaces(
  doc: ConfigurationDocument,
  spans: Span[],
  // Unknown in a file that no other file includes.
  area: string | undefined,
  makeId: () => string,
): IdPlace[] {
  if (isUnreadable(configurationYaml(doc), doc.getText())) return [];
  const places = new Map<Node, IdPlace>();
  for (const span of spans) {
    const place = placeAt(doc, span, area, makeId());
    if (place && !places.has(place.node)) places.set(place.node, place);
  }
  return provenPlaces(doc, [...places.values()]);
}

// The automation that starts on this line, when there is no more of it yet.
export function newAutomation(
  doc: ConfigurationDocument,
  line: number,
  area: string | undefined,
) {
  const text = doc.getText();
  return idOwners(doc, area).find(
    ({ node, domain }) =>
      domain === "automation" &&
      isMap(node) &&
      node.items.length === 1 &&
      !!node.range &&
      lineStart(text, node.range[0]) === line,
  );
}
