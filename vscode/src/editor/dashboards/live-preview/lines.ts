import { Document, isMap, isScalar, isSeq, Scalar } from "yaml";

import { mapping } from "../../../protocol/values.ts";
import { documentText } from "../../yaml/write.ts";

// A piece of YAML without the indentation of where it was.
export type Piece = {
  comments: string[];
  lines: string[];
  // Goes below the name of a field, and not behind it.
  block: boolean;
  isList: boolean;
};

// How much deeper Spook writes something that is below something else.
export const step = 2;

// Home Assistant does not take these in a text, or makes something else of
// them. Behind a backslash they are fine.
const unwritable =
  /[\0-\x08\v\f\r\x0e-\x1f\x7f-\x9f\u2028\u2029\ufeff\ufffe\uffff]|\p{Surrogate}/u;

function escaped(value: string) {
  const code = (sign: string) =>
    `\\u${sign.charCodeAt(0).toString(16).padStart(4, "0")}`;
  return JSON.stringify(value).replace(new RegExp(unwritable, "gu"), code);
}

export const indented = (lines: string[], indent: string) =>
  lines.map((line) => (line ? indent + line : line));

export const linesText = (lines: string[], indent: string) =>
  indented(lines, indent)
    .map((line) => line + "\n")
    .join("");

// A value between brackets, on one line.
export function flowText(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(flowText).join(", ")}]`;
  if (mapping(value))
    return `{${Object.entries(value)
      .filter(([, child]) => child !== undefined)
      .map(([key, child]) => `${scalarInFlow(key)}: ${flowText(child)}`)
      .join(", ")}}`;
  return scalarInFlow(value);
}

const isQuoted = ({ type }: Scalar) => !!type?.startsWith("QUOTE_");

export function scalarInFlow(value: unknown, before?: unknown) {
  if (typeof value === "string" && unwritable.test(value))
    return escaped(value);
  const document = new Document([value]);
  if (isSeq(document.contents)) {
    document.contents.flow = true;
    const item = document.contents.items[0];
    if (isScalar(item) && isScalar(before) && isQuoted(before))
      item.type = before.type;
  }
  return documentText(document, { lineWidth: 0 })
    .trim()
    .slice(1, -1)
    .trim()
    .replace(/,$/, "");
}

// The lines of a value after its name. The first one goes behind the colon.
export function scalarLines(value: unknown, before?: unknown): string[] {
  if (typeof value === "string" && unwritable.test(value))
    return [escaped(value)];
  const document = new Document({ k: value });
  const field = isMap(document.contents) && document.contents.items[0];
  if (field && typeof value === "string") {
    const scalar = new Scalar(value);
    // Quotes stay the quotes of the value before it, and a block stays a block.
    if (isScalar(before) && before.type !== "PLAIN" && before.type)
      scalar.type = before.type;
    field.value = scalar;
  }
  const lines = documentText(document, { lineWidth: 0 })
    .replace(/\n$/, "")
    .split("\n");
  return [lines[0].replace(/^k: ?/, ""), ...lines.slice(1)];
}

// Behind the dash of a list.
export function itemLines(piece: Piece, gap: number) {
  // The lines of a text over more lines count from the dash, the lines of a
  // mapping or a list from what comes after it.
  const indent = " ".repeat(piece.block ? 1 + gap : 0);
  const [first, ...rest] = piece.lines;
  return [
    ...piece.comments,
    "-" + " ".repeat(gap) + first,
    ...indented(rest, indent),
  ];
}

// Behind or below the name of a field.
export function fieldLines(key: string, piece: Piece, listIndent: number) {
  const name = scalarLines(key)[0];
  if (!piece.block) {
    const [first, ...rest] = piece.lines;
    return [...piece.comments, `${name}: ${first}`, ...rest];
  }
  const indent = " ".repeat(piece.isList ? listIndent : step);
  return [`${name}:`, ...indented([...piece.comments, ...piece.lines], indent)];
}
