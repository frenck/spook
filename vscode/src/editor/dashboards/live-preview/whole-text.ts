import { visit } from "yaml";

import type { Span } from "../../yaml/spans.ts";
import type { Edit } from "../../yaml/spans.ts";
import { applyEdits } from "../../yaml/spans.ts";
import type { Shown } from "./shown.ts";

// The text the way the rest works with it: with lines that end in one way, and
// all of them end. A text of more lines that ended there without a line break
// would get one from that. The sign in front of it then has to say it has none.
export function wholeOf(
  text: string,
  read: (text: string) => Shown,
  known?: Shown,
) {
  const plain = text.replaceAll("\r\n", "\n");
  const own = (plain === text && known) || read(plain);
  if (plain.endsWith("\n")) return { plain, whole: plain, shown: own };

  const whole = plain + "\n";
  const shown = read(whole);
  const { doc, meaning } = own;
  if (meaning(doc.contents!) === shown.meaning(shown.doc.contents!))
    return { plain, whole, shown };

  let sign: Edit | undefined;
  visit(doc, {
    Scalar(_key, { srcToken }) {
      if (srcToken?.type !== "block-scalar") return;
      for (const token of srcToken.props)
        if (token.type === "block-scalar-header") {
          const { offset: start, source } = token;
          const text = `${source.replace("+", "")}-`;
          sign = { start, end: start + source.length, text };
        }
    },
  });
  const signed = applyEdits(whole, sign ? [sign] : []);
  return { plain, whole: signed, shown: read(signed), sign };
}

// The same edits for a text without a line break at its end. That stays so,
// unless a text in it needs the one it ends with.
export function atEnd(
  edits: Edit[],
  length: number,
  needsBreak: boolean,
): Edit[] {
  const result = edits.map((edit) => ({ ...edit }));
  const last = result.at(-1);
  if (!last || last.end < length) {
    if (!needsBreak) return result;
    result.push({ start: length, end: length, text: "\n" });
    return result;
  }
  // What starts after the end of the text needs the line break it lacked.
  if (last.start > length) last.text = "\n" + last.text;
  else if (last.end === length) last.text += "\n";
  last.start = Math.min(last.start, length);
  last.end = length;
  if (!needsBreak) last.text = last.text.replace(/\n$/, "");
  return result;
}

// Back to the text without that sign.
export function withoutSign(sign: Edit | undefined) {
  const signEnd = sign ? sign.start + sign.text.length : 0;
  const longer = sign ? signEnd - sign.end : 0;
  return <Place extends Span>(range: Place) => ({
    ...range,
    start: range.start - (range.start >= signEnd ? longer : 0),
    end: range.end - (range.end >= signEnd ? longer : 0),
  });
}

// Back to the text with the line breaks it has. Every one before a place takes
// one more character on Windows.
export function withItsBreaks(text: string) {
  const breaks = [...text.matchAll(/\r\n/g)].map(({ index }) => index);

  function place(offset: number) {
    let [low, high] = [0, breaks.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (breaks[middle] - middle < offset) low = middle + 1;
      else high = middle;
    }
    return Math.min(offset + low, text.length);
  }
  return ({ start, end }: Span): Span => ({
    start: place(start),
    end: place(end),
  });
}
