import { t } from "../../../i18n.ts";
import { homeReads } from "../../yaml/home-reads.ts";
import type { ConfigurationDocument } from "../sections.ts";
import { plainWords, textPlaces, type TextPlace } from "./places.ts";

export const quotesCode = "yaml.quotes";

export type QuoteProblem = {
  start: number;
  end: number;
  message: string;
  // The same word in quotes. Not there when somebody likely means another one.
  text?: string;
  // Which value it is part of, like all states in one list.
  value: number;
};

// A number that Home Assistant turns into the very same text.
const sameAsText =
  /^(?:0|-?[1-9]\d{0,14}|-?(?:0|[1-9]\d{0,14})\.(?:0|\d{0,8}[1-9]))$/;

function problem(source: string, need: TextPlace["need"]) {
  const read = homeReads(source);
  const text = JSON.stringify(source);
  if (read.type === "boolean") {
    if (need === "scene") return;
    const value = String(read.value);
    // No state is called true. It is one of the words that are read as true.
    if (need === "state" && source.toLowerCase() === value)
      return {
        message: t(
          'Home Assistant reads this as {0}, and a state is always text. If you mean {1}, write "{1}" in quotes.',
          value,
          read.value ? "on" : "off",
        ),
      };
    return {
      message: t(
        "Home Assistant reads this as {0}, not as the text {1}.",
        value,
        source,
      ),
      text,
    };
  }

  if (read.type === "number") {
    if (need === "words" && sameAsText.test(source)) return;
    return {
      message: t(
        "Home Assistant reads this as the number {0}, not as the text {1}.",
        Number.isNaN(read.value) ? ".nan" : String(read.value),
        source,
      ),
      text,
    };
  }
  if (read.type === "date" && need !== "words")
    return {
      message: t(
        "Home Assistant reads this as a date, not as the text {0}.",
        source,
      ),
      text,
    };
}

export function quoteProblems(
  doc: ConfigurationDocument,
  area: string | undefined,
  domain: string | undefined,
) {
  return problemsAt(textPlaces(doc, area, domain));
}

export function problemsAt(places: Iterable<TextPlace>) {
  const problems: QuoteProblem[] = [];
  for (const [value, place] of [...places].entries())
    for (const { source, range } of plainWords(place)) {
      const found = problem(source, place.need);
      if (found)
        problems.push({ start: range[0], end: range[1], value, ...found });
    }
  return problems.sort((a, b) => a.start - b.start);
}
