import type { TargetReference } from "../target-references.ts";

type Change = { rangeOffset: number; rangeLength: number; text: string };

const partOfId = /[\p{L}\p{M}\p{N}_-]/u;

// Where these are after somebody typed. An ID that is no longer there as it was
// is another one, and nobody looked that one up yet.
export function followed(
  references: TargetReference[],
  changes: readonly Change[],
  text: string,
): TargetReference[] {
  // One event lists its changes against the text from before all of them.
  const bottomUp = [...changes].sort((a, b) => b.rangeOffset - a.rangeOffset);
  return references.flatMap((reference) => {
    let { start, end } = reference;
    for (const { rangeOffset, rangeLength, text } of bottomUp) {
      if (rangeOffset >= end) continue;
      if (rangeOffset + rangeLength > start) return [];
      start += text.length - rangeLength;
      end += text.length - rangeLength;
    }
    if (
      text.slice(start, end) !== reference.id ||
      partOfId.test(text[start - 1] ?? "") ||
      partOfId.test(text[end] ?? "")
    )
      return [];
    return [{ ...reference, start, end }];
  });
}
