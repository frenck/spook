import type { CompletionSource } from "../../completion/source.ts";
import { templatePosition } from "../source.ts";

export type NumberEdit = { start: number; end: number; text: string };

const quote = String.raw`(?:\\?"|''?)`;
const state = String.raw`states\(\s*${quote}[a-z0-9_]+\.[a-z0-9_]+${quote}\s*\)`;
const operator = String.raw`(?:[<>]=?|[!=]=)`;
const number = String.raw`-?\d+(?:\.\d+)?(?![\w.])`;
const compared = new RegExp(
  String.raw`(?<![\w.])(?:(${state})(?=\s*${operator}\s*${number})|(${number}\s*${operator}\s*)(${state})(?!\s*[|.\[]))`,
  "g",
);

export function comparesNumber(line: string) {
  return line.includes("states(") && line.search(compared) >= 0;
}

// A state is always text, and Jinja does not compare text with a number.
export function numberComparisons(
  source: Pick<CompletionSource, "text" | "jinja">,
  span: { start: number; end: number },
): NumberEdit[] {
  const line = source.text.slice(span.start, span.end);
  const edits: NumberEdit[] = [];
  for (const match of line.matchAll(compared)) {
    const [whole, , before = ""] = match;
    const start = span.start + match.index + before.length;
    const position = templatePosition(source, start);
    if (
      !position ||
      position.quote ||
      position.path ||
      position.method ||
      position.kind !== "function" ||
      position.locals?.has("states")
    )
      continue;
    const end = span.start + match.index + whole.length;
    edits.push({ start: end, end, text: " | float" });
  }
  return edits;
}
