import {
  type Document,
  isScalar,
  type ParsedNode,
  parseDocument,
  Scalar,
  visit,
  type YAMLError,
} from "yaml";

import { fits, meaning, type Shape } from "./fits.ts";
import { below, type Line, readLines } from "./lines.ts";
import {
  counts,
  previous,
  type Repair,
  repairs,
  stepNames,
} from "./repairs.ts";

type Parsed = Document.Parsed<ParsedNode>;

export function parsed(text: string): Parsed {
  return parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    logLevel: "error",
  });
}

// Trying is cheap, but a file that is broken everywhere has no end of ways.
const attempts = 250;
const deepest = 4;
const rounds = 8;
// How many lines all the tries together can read. This is while somebody types.
const enough = 20_000;
// From here on, only what is near a mistake is read.
const long = 200;

const lineAt = (lines: Line[], offset: number) => {
  let low = 0;
  let high = lines.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (lines[middle].start <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
};

const targetFields = /^(?:entity|device|area|floor|label)_id$/;
const callers = ["action", "service", "perform_action", "trigger", "condition"];
const id = String.raw`[a-z0-9_]+\.[a-z0-9_]+`;
const gluedText = new RegExp(`^(?:- ?)?${id}(?:\\s+-\\s?${id})+$|^-${id}$`);

// What can be read as YAML, but not as what anybody meant. Only what Home
// Assistant refuses for sure.
function misread(doc: Parsed) {
  const offsets: number[] = [];
  visit(doc, {
    Pair(_, { key }) {
      // Without its space, the dash is part of the name.
      if (
        isScalar(key) &&
        key.type === "PLAIN" &&
        key.range &&
        /^-[a-z_]+$/.test(String(key.value))
      )
        offsets.push(key.range[0]);
    },
    Scalar(key, { type, source, range }) {
      if (key === "key" || type !== "PLAIN" || !source || !range) return;
      if (!gluedText.test(source)) return;
      const second = source.search(/\s-/);
      offsets.push(range[0] + (source.startsWith("-") ? 0 : second + 1));
    },
    Map(_, map) {
      if (map.flow || !callers.some((name) => map.has(name))) return;
      const call = map.has("action") || map.has("service");
      for (const [index, { key, value }] of map.items.entries()) {
        const name = isScalar(key) ? key.value : undefined;
        const empty = !value || (isScalar(value) && !value.source);
        const after = map.items[index + 1]?.key;
        if (!empty || !isScalar(after) || !after.range) continue;
        const below = String(after.value);
        const under =
          name === "target"
            ? targetFields.test(below)
            : name === "data" && call && !stepNames.test(below);
        if (under) offsets.push(after.range[0]);
      }
    },
  });
  return offsets;
}

type Problem = {
  offset: number;
  // The lines the mistake can be on, the likely one first.
  lines: number[];
  // The last line that shows there is a mistake.
  last: number;
};

// The first mistake that shows on this line or below it. One of them can give
// an error on every other line, so only that one is worked out. Without an
// error, what is read the wrong way is next.
function firstProblem(
  doc: Parsed,
  lines: Line[],
  from = 0,
): Problem | undefined {
  if (doc.errors.length) {
    const error = doc.errors.find((one) => lastLine(one, lines) >= from);
    return error && problemOf(error, lines);
  }
  for (const offset of misread(doc).sort((a, b) => a - b)) {
    const line = lineAt(lines, offset);
    if (line >= from) return { offset, lines: [line], last: line };
  }
}

const lastLine = ({ pos: [start, end] }: YAMLError, lines: Line[]) =>
  lineAt(lines, Math.max(start, end - 1));

function problemOf(error: YAMLError, lines: Line[]): Problem {
  const first = lineAt(lines, error.pos[0]);
  const last = lastLine(error, lines);
  const near = [last, first];
  // The parser often gives up a line too early or too late.
  for (let line = last + 1; line < lines.length; line++)
    if (counts(lines[line])) {
      near.push(line);
      break;
    }
  for (let from = first, count = 0; count < 2; count++) {
    const line = previous(lines, from);
    if (line === undefined) break;
    near.push((from = line));
  }
  // The first line below what these are part of can miss its dash.
  for (const line of [first, last]) {
    const { indent, column } = lines[line];
    for (const beside of new Set([indent, column])) {
      let child: number | undefined;
      let at = previous(lines, line);
      while (at !== undefined && lines[at].indent >= beside) {
        if (lines[at].indent === beside) child = at;
        at = previous(lines, at);
      }
      if (child !== undefined) near.push(child);
      if (at !== undefined) near.push(at);
    }
  }
  const usable = near.filter((line) => counts(lines[line]));
  return { offset: error.pos[0], lines: [...new Set(usable)], last };
}

const hasTabs = ({ text, kind }: Line) => kind !== "text" && /^ *\t/.test(text);

function applied(lines: Line[], texts: Map<number, string>) {
  return lines.map(({ text }, index) => texts.get(index) ?? text).join("\n");
}

type Solution = { repairs: Repair[]; value: string; cost: number };

const sameRepair = (a: Repair, b?: Repair) =>
  a.kind === b?.kind &&
  a.line === b.line &&
  a.to === b.to &&
  a.placed.length === b.placed.length;

type Try = {
  text: string;
  placed: Set<number>;
  repairs: Repair[];
  cost: number;
  // Where the first mistake was before the last repair.
  before?: { line: number; last: number; broken: boolean };
};

// What this says when it is right, or the mistake that is left.
function weigh({ text, placed }: Try, shape: Shape, taken: Set<string>) {
  const doc = parsed(text);
  const lines = readLines(text);
  const problem = firstProblem(doc, lines);
  if (problem) return { lines, problem, broken: !!doc.errors.length };

  const moved = (node: unknown) => {
    const { range } = node as { range?: [number, number, number] | null };
    if (!range) return false;
    const last = lineAt(lines, Math.max(range[0], range[1] - 1));
    for (let line = lineAt(lines, range[0]); line <= last; line++)
      if (placed.has(line)) return true;
    return false;
  };
  // Text that took in the line below it is not what anybody meant.
  let swallows = false;
  visit(doc, {
    Scalar(_, { type, range }) {
      if (type !== "PLAIN" || !range) return;
      const last = lineAt(lines, Math.max(range[0], range[1] - 1));
      for (let line = lineAt(lines, range[0]); line < last; line++)
        swallows ||=
          placed.has(line) ||
          placed.has(line + 1) ||
          lines[line + 1].kind === "item";
      if (swallows) return visit.BREAK;
    },
  });
  if (swallows || !fits(doc.contents, shape, moved, taken)) return;

  // An alias says the same in every reading. Following it can fail: its anchor
  // may be in a part of the file that is not read here.
  visit(doc, { Alias: (_, { source }) => new Scalar("*" + source) });
  return { value: meaning(doc.toJS()) };
}

// Every way to make this right with the fewest repairs, and what it then says.
function solutions(
  text: string,
  shape: Shape,
  taken: Set<string>,
  budget: { lines: number },
) {
  const seen = new Set([text]);
  let left = attempts;
  let tries: Try[] = [{ text, placed: new Set(), repairs: [], cost: 0 }];

  for (let depth = 0; depth <= deepest && tries.length; depth++) {
    const found: Solution[] = [];
    const next: Try[] = [];
    for (const attempt of tries) {
      const { placed, repairs: made, cost, before } = attempt;
      if (!left-- || budget.lines < 0) return [];
      const result = weigh(attempt, shape, taken);
      budget.lines -= attempt.text.split("\n").length;
      if (!result) continue;
      if (result.value !== undefined) {
        found.push({ repairs: made, value: result.value, cost });
        continue;
      }
      const { lines, problem, broken } = result;
      const line = lineAt(lines, problem.offset);
      const { last } = problem;
      // It has to get better, and not only different.
      if (before && broken && !before.broken) continue;
      if (before && broken === before.broken)
        if (line < before.line || (line === before.line && last <= before.last))
          continue;

      for (const [distance, candidate] of problem.lines.entries()) {
        if (made.some(({ placed }) => placed.includes(candidate))) continue;
        for (const repair of repairs(lines, candidate)) {
          const text = applied(lines, repair.texts);
          if (seen.has(text)) continue;
          seen.add(text);
          next.push({
            text,
            placed: new Set([
              ...placed,
              ...repair.placed,
              ...(repair.under ?? []),
            ]),
            repairs: [...made, repair],
            cost:
              cost +
              10 * repair.texts.size +
              distance +
              // Nobody writes one without its list, and misses all the spaces.
              (repair.kind === "dash" ? 0 : 10),
            before: { line, last, broken },
          });
        }
      }
    }
    if (found.length) return found;
    tries = next;
  }
  return [];
}

// Nobody who means a place far away ends up right next to another one.
function closest(readings: Solution[]) {
  const steps = readings.map(({ repairs: [first, ...rest] }) =>
    first?.kind === "indent" && !rest.length
      ? { line: first.line, step: Math.abs(first.to - first.from) }
      : undefined,
  );
  const line = steps[0]?.line;
  if (steps.some((one) => !one || one.line !== line)) return;
  const least = Math.min(...steps.map((one) => one!.step));
  const near = readings.filter((_, index) => steps[index]!.step < 3 * least);
  if (near.length === 1) return near;
}

// What changes when all of it is done.
function changes({ repairs }: Solution, lines: Line[]) {
  const texts = new Map(repairs.flatMap(({ texts }) => [...texts]));
  for (const [line, text] of texts)
    if (text === lines[line].text) texts.delete(line);
  return texts;
}

// Whoever changes the same and then something else, sees a mistake that is not
// there.
function smallest(readings: Solution[], lines: Line[]) {
  const all = readings.map((one) => changes(one, lines));
  return readings.filter(
    (_, index) =>
      !all.some(
        (other) =>
          other.size < all[index].size &&
          [...other].every(([line, text]) => all[index].get(line) === text),
      ),
  );
}

// What all readings start with is certain, also when the rest is not.
function certain(found: Solution[], lines: Line[]) {
  const readings = new Map<string, Solution>();
  for (const solution of found) {
    const known = readings.get(solution.value);
    if (!known || solution.cost < known.cost)
      readings.set(solution.value, solution);
  }
  const all = smallest([...readings.values()], lines);
  const [first, ...others] = closest(all) ?? all;
  if (!first) return [];
  const until = first.repairs.findIndex((repair, index) =>
    others.some(({ repairs }) => !sameRepair(repair, repairs[index])),
  );
  return until < 0 ? first.repairs : first.repairs.slice(0, until);
}

// What has to go back to where it was did not have to move along with the line
// above it. When a line needs more than one repair, no single one is right.
function apart(repairs: Repair[], lines: Line[]) {
  const own: Repair[] = [];
  for (const repair of repairs) {
    const again = [...repair.texts.keys()].some((line) =>
      own.some(({ texts }) => texts.has(line)),
    );
    if (!again) {
      own.push(repair);
      continue;
    }
    const back = [...repair.texts].every(
      ([line, text]) => text === lines[line].text,
    );
    if (!back) return [];
    for (const [index, before] of own.entries())
      own[index] = {
        ...before,
        texts: new Map(
          [...before.texts].filter(([line]) => !repair.texts.has(line)),
        ),
      };
  }
  return own;
}

// The part of the text that a mistake can be about: from the line at the left
// before it, up to the next one after it.
function around(lines: Line[], { lines: near, last }: Problem) {
  const atLeft = ({ kind, indent }: Line) =>
    indent === 0 && (kind === "key" || kind === "item" || kind === "glued");
  let start = Math.min(...near);
  while (start > 0 && !atLeft(lines[start])) start--;
  if (start && near.some((line) => lines[line].indent === 0)) {
    start--;
    while (start > 0 && !atLeft(lines[start])) start--;
  }
  let end = Math.max(last, ...near) + 1;
  while (end < lines.length && !atLeft(lines[end])) end++;

  const all = Array.from({ length: end - start }, (_, index) => start + index);
  return all.length > long
    ? closeBy(lines, all, Math.min(...near), Math.max(last, ...near))
    : all;
}

// A long list says the same about its place as a short one. So of the rows
// before and after the mistake, the ones right next to it are enough.
function closeBy(lines: Line[], all: number[], from: number, to: number) {
  const kept: number[] = [];
  const end = all.at(-1)! + 1;
  const isRow = (index: number, indent: number) =>
    index < end &&
    lines[index].kind === "item" &&
    lines[index].indent === indent;
  // The lists below the mistake that have a row here already.
  let shown: number[] = [];

  for (let index = all[0]; index < end; index++) {
    const { kind, indent } = lines[index];
    const past = Math.min(below(lines, index, indent), end);
    if (kind === "item" && past <= from) {
      if (isRow(past, indent) && below(lines, past, indent) <= from) {
        index = past - 1;
        continue;
      }
    } else if (kind === "item" && index > to) {
      if (shown.includes(indent)) {
        index = past - 1;
        continue;
      }
      shown = [...shown.filter((other) => other < indent), indent];
    } else if (kind === "key" && index > to)
      shown = shown.filter((other) => other <= indent);
    kept.push(index);
  }
  return kept;
}

// The same place in the text as it was, before the repairs above it.
function placeBefore(offset: number, now: Line[], before: Line[]) {
  const line = lineAt(now, offset);
  const { text, start } = now[line];
  const longer = before[line].text.length - text.length;
  const column = Math.max(0, offset - start + longer);
  return before[line].start + Math.min(column, before[line].text.length);
}

// One mistake can confuse the parser more than once.
function once(errors: YAMLError[], lines: Line[]) {
  let until = -1;
  return errors.filter(({ code, pos: [start, end] }) => {
    const line = lineAt(lines, start);
    if (line <= until && code !== "DUPLICATE_KEY") return false;
    until = Math.max(until, lineAt(lines, Math.max(start, end - 1)));
    return true;
  });
}

export type Found = {
  repair: Repair;
  // The lines as they were when this one was found.
  lines: Line[];
  last: number;
};

// The mistakes that have exactly one way to put them right, and the errors of
// the parser that none of them explains.
export function findRepairs(
  text: string,
  shape: Shape | undefined,
  doc = parsed(text),
) {
  const original = readLines(text);
  const found: Found[] = [];
  let lines = original;
  let current = doc;
  // What is above this line was looked at already.
  let done = 0;
  const budget = { lines: enough };

  for (let round = 0; shape && round < rounds; round++) {
    const problem = firstProblem(current, lines, done);
    if (!problem) break;

    const near = around(lines, problem);
    const part = near.map((index) => lines[index]);
    const past = near.at(-1)! + 1;
    const cut = past - near[0] > near.length;
    done = cut ? problem.last + 1 : past;
    if (part.some(hasTabs)) continue;

    const texts = new Map<number, string>();
    const [start, end] = [near[0], near.at(-1)!];
    const taken = new Set(
      lines
        .filter((_, index) => index < start || index > end)
        .filter(({ kind, indent }) => kind === "key" && !indent)
        .map(({ key }) => key!),
    );
    const source = part.map(({ text }) => text).join("\n");
    const sure = certain(solutions(source, shape, taken, budget), part);
    for (const repair of apart(sure, part)) {
      const own = [...repair.texts].map(
        ([line, text]) => [near[line], text] as const,
      );
      for (const [line, text] of own) texts.set(line, text);
      const line = near[repair.line];
      const placed = repair.placed.map((line) => near[line]);
      found.push({
        repair: { ...repair, line, placed, texts: new Map(own) },
        lines,
        last: Math.max(problem.last, line),
      });
    }
    if (!texts.size) continue;
    const next = applied(lines, texts);
    current = parsed(next);
    lines = readLines(next);
  }

  const errors = once(current.errors, lines).map(({ code, message, pos }) => ({
    code,
    message,
    start: placeBefore(pos[0], lines, original),
    end: placeBefore(pos[1], lines, original),
  }));
  return { found, errors, original };
}
