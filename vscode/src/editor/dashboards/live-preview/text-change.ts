import { applyEdits, type Edit, type Span } from "../../yaml/spans.ts";
import { checkChange } from "./check.ts";
import { canonical } from "./compare.ts";
import { nameOf } from "./part-reader.ts";
import { placesIn } from "./places.ts";
import type { ShownDashboard } from "./shown.ts";
import { sourcesIn } from "./sources.ts";
import { atEnd, wholeOf, withItsBreaks, withoutSign } from "./whole-text.ts";
import { type TextChange, writeChange } from "./writer.ts";

// A dashboard as it was before. A card that comes back gets its own YAML back.
export type EarlierVersion = {
  text: string;
  // Of everything that moves around as a whole. Reading the YAML again takes
  // long, so that is only for a version that has what came back.
  names: ReadonlySet<string>;
  again: () => ShownDashboard;
};

// Looks for the text of a card in the versions of before.
function sourcesBefore(
  older: readonly EarlierVersion[],
  read: (text: string) => ShownDashboard,
) {
  const known = new Map<EarlierVersion, ReturnType<typeof sourcesIn>>();
  function sourcesOf(old: EarlierVersion) {
    let sources = known.get(old);
    if (!sources) {
      const { whole, shown } = wholeOf(old.text, read, old.again());
      sources = sourcesIn(whole, shown, placesIn(whole));
      known.set(old, sources);
    }
    return sources;
  }

  return (value: unknown) => {
    const name = nameOf(canonical(value));
    for (const old of older) {
      const found = old.names.has(name) && sourcesOf(old)(value);
      if (found) return found.piece;
    }
  };
}

// The smallest edits that make this YAML say what came back from the page.
// Throws a Refusal when that cannot be done without losing something.
export function changeText(
  text: string,
  read: (text: string) => ShownDashboard,
  next: unknown,
  older: readonly EarlierVersion[] = [],
): TextChange {
  const { plain, whole, shown, sign } = wholeOf(text, read);
  const made = writeChange(whole, shown, next, sourcesBefore(older, read));

  const unsigned = withoutSign(sign);
  const madeEdits = made.edits.map(unsigned);
  const placed = withItsBreaks(text);
  const placedToo = (range: Span) => placed(unsigned(range));
  const isWindows = plain.length < text.length;

  function finished(edits: Edit[]): TextChange {
    const change = {
      edits: edits.map((edit) => ({
        ...placed(edit),
        text: isWindows ? edit.text.replaceAll("\n", "\r\n") : edit.text,
      })),
      gone: made.gone.map(placedToo),
      replaced: made.replaced.map(placedToo),
      guessed: made.guessed.map(placedToo),
    };
    const after = applyEdits(text, change.edits);
    checkChange({ ...change, before: text, after, read, config: next });
    return change;
  }

  if (whole === plain) return finished(madeEdits);

  const isOver = ({ start, end }: Edit) =>
    !!sign && start <= sign.start && end >= sign.end;
  const withSign =
    sign && !madeEdits.some(isOver)
      ? [...madeEdits, sign].sort((one, other) => one.start - other.start)
      : madeEdits;
  for (const edits of sign ? [madeEdits, withSign] : [madeEdits])
    try {
      return finished(atEnd(edits, plain.length, false));
    } catch {
      // The next one gives it what it needs.
    }
  return finished(atEnd(withSign, plain.length, true));
}
