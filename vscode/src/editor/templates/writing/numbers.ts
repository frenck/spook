import type { CompletionSource } from "../../completion/source.ts";
import { templatePosition, templateAround } from "../source.ts";

export type NumberEdit = { start: number; end: number; text: string };

const quote = String.raw`(?:\\?"|''?)`;
const state = String.raw`states\(\s*${quote}[a-z0-9_]+\.[a-z0-9_]+${quote}\s*\)`;
const operator = String.raw`(?:[<>]=?|[!=]=)`;
const number = String.raw`-?\d+(?:\.\d+)?(?![\w.])`;
const compared = new RegExp(
  String.raw`(?<![\w.])(${number}\s*${operator}\s*)?(${state})(\s*${operator}\s*${number})?`,
  "g",
);

// What can stand right before and after a whole comparison. With anything else
// there, like in '1' ~ states('sensor.a') > 5, the state is only a part of what
// gets compared, and a filter would change what the template means.
const opening =
  /(?:\{\{[-+]?|[([{,:]|(?<![=!<>])=|\b(?:and|or|not|if|elif|else))\s*$/;
const closing = /^\s*(?:[-+]?[%}]\}|[)\]},:]|(?:and|or|if|else)\b|$)/;

function comparisons(line: string) {
  if (!line.includes("states(")) return [];
  return [...line.matchAll(compared)].filter(
    ([, before, , after]) => before || after,
  );
}

export function comparesNumber(line: string) {
  return comparisons(line).length > 0;
}

// A state is always text, and Jinja does not compare text with a number.
export function numberComparisons(
  source: Pick<CompletionSource, "text" | "jinja">,
  span: { start: number; end: number },
): NumberEdit[] {
  const line = source.text.slice(span.start, span.end);
  const edits: NumberEdit[] = [];
  for (const match of comparisons(line)) {
    const [whole, before = "", value] = match;
    const from = span.start + match.index;
    const start = from + before.length;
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

    // The template can go on over more lines.
    const first = templateAround(source, from);
    const last = templateAround(source, from + whole.length);
    if (
      !first ||
      !last ||
      !opening.test(first.source.slice(0, first.at)) ||
      !closing.test(last.source.slice(last.at))
    )
      continue;

    const end = start + value.length;
    edits.push({ start: end, end, text: " | float" });
  }
  return edits;
}
