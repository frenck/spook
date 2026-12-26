import { leadingSpaces } from "../lines.ts";
import { below, type Line } from "./lines.ts";

// One way to put a line right. It only changes spaces and dashes.
export type Repair = {
  kind: "indent" | "dash" | "space" | "spaces";
  // The line it is about.
  line: number;
  // Every line that ends up at another place in the YAML, not only on the page.
  placed: number[];
  // The lines that end up below these. They have to be right there as well.
  under?: number[];
  // The new text of each line that changes.
  texts: Map<number, string>;
  // Where the line was, and where it goes.
  from: number;
  to: number;
};

// What a step can have next to its data. At the place of a step, these are
// where they belong.
export const stepNames =
  /^(?:alias|note|enabled|continue_on_error|action|service|target|data|data_template|entity_id|response_variable|metadata)$/;

// A step does not start with one of these.
const never =
  /^(?:target|data|data_template|entity_id|response_variable|metadata|enabled|continue_on_error)$/;

// The start of a value on the lines below it, and not something to read.
const swallowed = /^[a-z_]+:(?: *[|>][-+]?)?$/;

const pad = (width: number) => " ".repeat(width);

class Changes {
  readonly texts = new Map<number, string>();
  impossible = false;
  readonly lines: Line[];
  constructor(lines: Line[]) {
    this.lines = lines;
  }

  // Moves whole lines, so what is inside a block of text stays as it is.
  move(from: number, to: number, delta: number) {
    if (!delta) return;
    for (let index = from; index < to; index++) {
      const { text, indent, kind } = this.lines[index];
      if (!text.trim() && indent < Math.max(-delta, 1)) continue;
      // This line is in a block of text because of the same mistake.
      if (kind === "text" && swallowed.test(text.trim()))
        this.impossible = true;
      const spaces = kind === "text" ? leadingSpaces(text) : indent;
      if (spaces + delta >= 0)
        this.texts.set(index, pad(spaces + delta) + text.slice(spaces));
      else if (kind === "text") this.impossible = true;
      // A comment or the rest of a quoted text can start anywhere.
      else if (kind === "empty" || kind === "inside")
        this.texts.set(index, text.trimStart());
      else this.impossible = true;
    }
  }
}

const isRow = ({ kind }: Line) => kind === "item" || kind === "glued";
export const counts = ({ kind }: Line) =>
  kind !== "empty" && kind !== "text" && kind !== "inside";

function next(lines: Line[], from: number, to = lines.length) {
  for (let index = from; index < to; index++)
    if (counts(lines[index])) return index;
}

export function previous(lines: Line[], from: number) {
  for (let index = from - 1; index >= 0; index--)
    if (counts(lines[index])) return index;
}

// The places a line can go to: next to what is open above it, or below the last
// line when that one still waits for a value.
function places(lines: Line[], index: number) {
  const found = new Set<number>();
  let lowest = Infinity;
  for (let above = index - 1; above >= 0 && lowest > 0; above--) {
    const line = lines[above];
    if (!counts(line) || line.indent >= lowest) continue;
    if (lowest === Infinity && line.open) found.add(line.column + 2);
    found.add(line.indent).add(line.column);
    lowest = line.indent;
  }
  // The first of a list can be the one that is wrong.
  const after = next(lines, below(lines, index, lines[index].indent));
  if (after !== undefined) found.add(lines[after].indent);
  return found;
}

type Along = "all" | "group" | "own";

function moveTo(lines: Line[], index: number, to: number, along: Along) {
  const group = along === "group";
  const { indent } = lines[index];
  const changes = new Changes(lines);
  const placed: number[] = [];
  const under: number[] = [];
  const delta = to - indent;

  // The name above it waits for a value, and this is it.
  const above = previous(lines, index);
  if (above !== undefined && lines[above].open && lines[above].key) {
    const { column } = lines[above];
    if (indent > column && (isRow(lines[index]) ? to < column : to <= column))
      return;
  }

  for (let at = index; ;) {
    placed.push(at);
    let end = below(lines, at, indent);
    const own = lines[at];
    if (along === "own") {
      // What already is where this line goes to, was next to it.
      const beside = lines.findIndex(
        ({ indent, kind, key = "" }, index) =>
          index > at &&
          index < end &&
          indent === to &&
          kind === "key" &&
          key !== "entity_id" &&
          stepNames.test(key),
      );
      if (beside < 0) return;
      end = beside;
    }
    const child = lines
      .slice(at + 1, end)
      .find((line) => line.kind !== "empty" && line.text.trim());
    changes.move(at, at + 1, delta);
    // Lines that are where they have to be already do not have to move along.
    const inside = isRow(own)
      ? own.column - own.indent + (own.open && own.key ? 2 : 0)
      : 2;
    // And below what has its value already, nothing belongs to it.
    const full = !own.open && !own.block && (own.kind === "key" || !own.key);
    const right =
      (child?.indent === to + inside &&
        child.kind !== "inside" &&
        !(own.block && /[|>][-+]?\d/.test(own.text))) ||
      (full && child && counts(child) && child.kind !== "other");
    if (!right) changes.move(at + 1, end, delta);
    const until = below(lines, at, Math.min(indent, to));
    for (let line = at + 1; line < until; line++) under.push(line);

    const sibling = group ? next(lines, end) : undefined;
    const goesAlong =
      sibling !== undefined &&
      !(delta > 0 && stepNames.test(lines[sibling].key ?? "")) &&
      lines[sibling].indent === indent &&
      isRow(lines[sibling]) === isRow(lines[index]);
    if (!goesAlong) break;
    at = sibling;
  }
  if (changes.impossible || (group && placed.length < 2)) return;
  const kind = "indent" as const;
  return {
    kind,
    line: index,
    placed,
    under,
    texts: changes.texts,
    from: indent,
    to,
  };
}

// A dash without its space, and the same for the lines right below it.
function space(lines: Line[], index: number): Repair {
  const { indent } = lines[index];
  const changes = new Changes(lines);
  const placed: number[] = [];
  for (let at: number | undefined = index; at !== undefined;) {
    const line = lines[at];
    placed.push(at);
    changes.texts.set(
      at,
      pad(indent) + "- " + line.text.slice(indent + 1).trimStart(),
    );
    // The rest of the row stood right below what came after the dash.
    const end = below(lines, at, indent);
    for (let row = next(lines, at + 1, end); row !== undefined;) {
      const stop = below(lines, row, lines[row].indent);
      if (lines[row].indent === indent + 1) changes.move(row, stop, 1);
      row = next(lines, stop, end);
    }
    const sibling = next(lines, end);
    at =
      sibling !== undefined &&
      lines[sibling].kind === "glued" &&
      lines[sibling].indent === indent
        ? sibling
        : undefined;
  }
  return {
    kind: "space",
    line: index,
    placed,
    texts: changes.texts,
    from: indent,
    to: indent,
  };
}

// Too many spaces behind the dash, seen from the lines below it.
function spaces(lines: Line[], index: number): Repair | undefined {
  const { indent, column, text } = lines[index];
  if (column <= indent + 2 || /^-\s+-/.test(text.trimStart())) return;
  const child = next(lines, index + 1);
  if (child === undefined || lines[child].indent !== indent + 2) return;
  return {
    kind: "spaces",
    line: index,
    placed: [index],
    texts: new Map([[index, pad(indent) + "- " + text.slice(column)]]),
    from: column,
    to: indent + 2,
  };
}

// A row that misses its dash. What belongs to it goes along.
function dash(
  lines: Line[],
  index: number,
  at: number,
  along: boolean,
): Repair | undefined {
  const { indent, text } = lines[index];
  const delta = at + 2 - indent;
  if (at < 0 || delta < 0 || never.test(lines[index].key ?? "")) return;
  const changes = new Changes(lines);
  changes.texts.set(index, pad(at) + "- " + text.slice(indent));

  const placed = [index];
  const names = new Set([lines[index].key]);
  for (let row = index; ;) {
    const end = below(lines, row, indent);
    if (along || row !== index) changes.move(row + 1, end, delta);
    const sibling = next(lines, end);
    if (sibling === undefined) break;
    const line = lines[sibling];
    if (line.indent !== indent || line.kind !== "key" || names.has(line.key))
      break;
    names.add(line.key);
    placed.push(sibling);
    changes.move(sibling, sibling + 1, delta);
    row = sibling;
  }
  if (changes.impossible) return;
  return {
    kind: "dash",
    line: index,
    placed,
    texts: changes.texts,
    from: indent,
    to: at,
  };
}

// Everything that could be meant with this line. Most of it turns out to be no
// YAML at all, or nothing that Home Assistant knows.
export function* repairs(lines: Line[], index: number): Generator<Repair> {
  const line = lines[index];
  if (line.kind === "glued") {
    yield space(lines, index);
    return;
  }
  if (line.kind === "item") {
    const fewer = spaces(lines, index);
    if (fewer) yield fewer;
  } else {
    for (const at of [line.indent, line.indent - 2])
      for (const along of [true, false]) {
        const repair = dash(lines, index, at, along);
        if (repair) yield repair;
      }
  }
  if (line.kind === "other") return;
  for (const to of places(lines, index)) {
    if (to === line.indent) continue;
    for (const along of ["all", "group", "own"] as const) {
      const repair = moveTo(lines, index, to, along);
      if (repair) yield repair;
    }
  }
}
