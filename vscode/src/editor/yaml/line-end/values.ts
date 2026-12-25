import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  visit,
  type Scalar,
  type YAMLMap,
} from "yaml";
import { automationSlots } from "../../automations/automation-rows.ts";
import type { CompletionSource } from "../../completion/source.ts";

export type Edit = { start: number; end: number; text: string };
type Document = Pick<CompletionSource, "text" | "kind">;
type Line = { start: number; end: number };
type TextChange = { rangeOffset: number; rangeLength: number; text: string };

// Home Assistant reads these as a boolean, a number, a time or a date. Null is
// not one of them: to: null has a meaning of its own.
const native =
  /^(?:yes|no|on|off|true|false|[-+]?(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:e[-+]?\d+)?|[-+]?0[xb][\da-f_]+|[-+]?\d[\d_]*(?::[0-5]?\d)+(?:\.\d*)?|\d{4}-\d\d?-\d\d?(?:[Tt ].*)?)$/i;

// Reading a long document on every Enter is not free. Most lines hold nothing
// that could change. An item of a list can finish the items above it.
const candidate =
  /^ *(?:- +)*attribute *:|^ *- +[^\s:]+ *(?:#.*)?$|[\s:[,](?:yes|no|on|off|true|false|[-+.]?\d[^,\]#]*) *(?:[,\]]|#.*|$)/i;

export function mayChange(line: string) {
  return candidate.test(line);
}

const stateFields = ["to", "from", "not_to", "not_from", "state", "state_not"];

const durationFields = /^ *(?:- +)*(?:for|delay|timeout) *: +\d/;

const spoken =
  /^(?:(\d+) ?d(?:ays?)?)?(?: ?(\d+) ?h(?:(?:ou)?rs?)?)?(?: ?(\d+) ?m(?:in(?:ute)?s?)?)?(?: ?(\d+) ?s(?:ec(?:ond)?s?)?)?$/i;

// "1h30m" is how people say it, "01:30:00" is how Home Assistant reads it.
export function clockTime(value: string) {
  const match = spoken.exec(value);
  if (!value || !match) return;
  const [days, hours, minutes, seconds] = match
    .slice(1)
    .map((amount) => Number(amount ?? 0));
  const total = ((days * 24 + hours) * 60 + minutes) * 60 + seconds;
  if (!Number.isSafeInteger(total)) return;
  return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

function parsed(text: string) {
  const { contents } = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    logLevel: "error",
  });
  if (isMap(contents)) return contents;
}

// A plain value on its own, which nothing else refers to.
function plain(node: unknown): node is Scalar & { source: string } {
  return (
    isScalar(node) &&
    node.type === "PLAIN" &&
    !node.tag &&
    !node.anchor &&
    !!node.source &&
    !!node.range
  );
}

function values(node: unknown): unknown[] {
  return isSeq(node) && !node.tag ? node.items : [node];
}

type StateField = { row?: YAMLMap; value: unknown };

function* stateRows(root: YAMLMap, kind: Document["kind"]) {
  if (kind === "automation" || kind === "script") {
    for (const [scope, row] of automationSlots(root, kind)) {
      const platform =
        scope === "trigger"
          ? (row.get("trigger") ?? row.get("platform"))
          : scope === "condition" && row.get("condition");
      if (platform === "state") yield row;
    }
    return;
  }

  // Cards show themselves with the same conditions.
  const rows: YAMLMap[] = [];
  visit(root, {
    Map(_, row) {
      if (row.get("condition") === "state") rows.push(row);
    },
  });
  yield* rows;
}

// Every place that holds the state of an entity, which is always text.
function* states(root: YAMLMap, kind: Document["kind"]): Generator<StateField> {
  if (kind === "scene") {
    const entities = root.get("entities", true);
    if (!isMap(entities)) return;
    for (const { value } of entities.items)
      yield { value: isMap(value) ? value.get("state", true) : value };
    return;
  }

  for (const row of stateRows(root, kind))
    for (const field of stateFields)
      if (row.has(field)) yield { row, value: row.get(field, true) };
}

function touches(node: unknown, { start, end }: Line) {
  if (!isScalar(node) && !isSeq(node)) return false;
  return !!node.range && node.range[0] <= end && node.range[1] >= start;
}

// Where Spook wrote quotes in a document. The places move along with what
// changes around them, and one that somebody edits is no longer ours.
export class WrittenQuotes {
  private places: Line[] = [];
  private writing: Edit[] = [];

  // The next change that is exactly one of these edits is ours.
  expect(edits: Edit[]) {
    this.writing = edits;
  }

  has({ start, end }: Line) {
    return this.places.some(
      (place) => place.start === start && place.end === end,
    );
  }

  // All changes of one event refer to the text before it.
  follow(changes: readonly TextChange[]) {
    // VS Code also reports that a file was saved, without a change.
    if (!changes.length) return;
    const writing = this.writing;
    this.writing = [];

    const moved = (offset: number) =>
      changes.reduce(
        (sum, { rangeOffset, rangeLength, text }) =>
          rangeOffset + rangeLength <= offset
            ? sum + text.length - rangeLength
            : sum,
        offset,
      );
    const kept = this.places
      .filter(({ start, end }) =>
        changes.every(
          ({ rangeOffset, rangeLength }) =>
            rangeOffset + rangeLength <= start || rangeOffset >= end,
        ),
      )
      .map(({ start, end }) => {
        const from = moved(start);
        return { start: from, end: from + end - start };
      });
    const written = changes.flatMap(({ rangeOffset, rangeLength, text }) => {
      const own = writing.some(
        (edit) =>
          edit.start === rangeOffset &&
          edit.end === rangeOffset + rangeLength &&
          edit.text === text,
      );
      if (!own) return [];
      const end = moved(rangeOffset + rangeLength);
      return [{ start: end - text.length, end }];
    });
    this.places = [...kept, ...written];
  }
}

// The states on this line that Home Assistant would not read as text. When they
// turn out to be an attribute, the quotes Spook wrote around them go away again.
export function quotedStates(
  { text, kind }: Document,
  line: Line,
  ours: (value: Line) => boolean,
): Edit[] {
  const source = text.slice(line.start, line.end);
  const attribute = /^ *(?:- +)*attribute *: *\S/.test(source);
  const root = parsed(text);
  if (!root) return [];

  const edits: Edit[] = [];
  for (const { row, value } of states(root, kind)) {
    if (row?.has("attribute")) {
      if (attribute && touches(row.get("attribute", true), line))
        edits.push(...nativeAgain(value, ours));
      continue;
    }
    if (isAlias(value) || !touches(value, line)) continue;
    for (const node of values(value)) {
      if (!plain(node) || !native.test(node.source)) continue;
      const [start, end] = node.range!;
      edits.push({ start, end, text: JSON.stringify(node.source) });
    }
  }
  return edits.sort((a, b) => a.start - b.start);
}

// An attribute keeps its own type, so 5 and "5" are not the same there. Only
// take away quotes that nobody typed.
function nativeAgain(value: unknown, ours: (value: Line) => boolean): Edit[] {
  return values(value).flatMap((node) => {
    if (!isScalar(node) || node.type !== "QUOTE_DOUBLE" || !node.range)
      return [];
    const [start, end] = node.range;
    if (!ours({ start, end })) return [];
    return [{ start, end, text: String(node.value) }];
  });
}

function* durations(root: YAMLMap, kind: "automation" | "script") {
  for (const [scope, row] of automationSlots(root, kind)) {
    if (scope === "step") {
      yield row.get("delay", true);
      if (row.has("wait_template") || row.has("wait_for_trigger"))
        yield row.get("timeout", true);
    } else if (scope === "trigger" || scope === "condition") {
      yield row.get("for", true);
      const options = row.get("options", true);
      if (isMap(options)) yield options.get("for", true);
    }
  }
}

// The duration on this line, when it is written the way people say it.
export function clockDurations({ text, kind }: Document, line: Line): Edit[] {
  if (kind !== "automation" && kind !== "script") return [];
  if (!durationFields.test(text.slice(line.start, line.end))) return [];
  const root = parsed(text);
  if (!root) return [];

  for (const node of durations(root, kind)) {
    if (!plain(node) || !touches(node, line)) continue;
    const time = clockTime(node.source);
    if (!time) return [];
    const [start, end] = node.range!;
    return [{ start, end, text: JSON.stringify(time) }];
  }
  return [];
}
