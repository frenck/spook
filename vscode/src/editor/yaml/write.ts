import {
  type CreateNodeOptions,
  Document,
  type DocumentOptions,
  isPair,
  isScalar,
  isSeq,
  parseDocument,
  Scalar,
  type SchemaOptions,
  type ToStringOptions,
  visit,
} from "yaml";

import { needsQuotes } from "./home-reads.ts";

type Options = DocumentOptions &
  SchemaOptions &
  CreateNodeOptions &
  ToStringOptions;

// The way somebody wrote it stays the way it is. A new value has no such way,
// also when it took the place of another one.
function written(node: Scalar) {
  if (node.type && node.type !== "PLAIN") return true;
  return node.source !== undefined && node.source === node.value;
}

// Work around the cases where the yaml library writes text that reads back as
// something else, or not at all.
export function documentText(document: Document, options: ToStringOptions) {
  let singleSpaceLine = false;
  // What was set in a document that was read is not a node yet.
  const node = (value: unknown) =>
    typeof value === "string" ? new Scalar(value) : value;
  visit(document, {
    Pair(_, pair) {
      pair.key = node(pair.key);
      pair.value = node(pair.value);
    },
    Seq(_, list) {
      list.items = list.items.map(node);
    },
    Scalar(key, node) {
      const { value } = node;
      if (typeof value !== "string") return;

      // This can end up in a file, and Home Assistant reads those with other
      // rules. An on without quotes is not text there.
      if (!written(node) && needsQuotes(value, key === "key"))
        node.type = "QUOTE_DOUBLE";
      if (!value.includes("\n")) return;

      // Only spaces, tabs and line breaks: the library writes a block without
      // the indentation indicator it needs. Quotes keep such text as it is.
      if (/[ \t]/.test(value) && !value.trim()) node.type = "QUOTE_DOUBLE";

      if (value.includes("\n \n")) singleSpaceLine = true;
    },
  });

  // A line of exactly one space gets a stray backslash when quoted text is
  // spread over several lines. Keep quoted text on one line then.
  return document.toString(
    singleSpaceLine ? { ...options, doubleQuotedAsJSON: true } : options,
  );
}

export function yamlText(value: unknown, options: Options) {
  return documentText(new Document(value, null, options), options);
}

type Word = {
  value: string;
  written: string;
  start: number;
  end: number;
  path: (string | number)[];
};

const nameOf = (key: unknown) => (isScalar(key) ? String(key.value) : "");

// Every word that is only safe in quotes, whether it has them or not.
function riskyWords(text: string) {
  const document = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    logLevel: "error",
  });
  const words = new Map<string, Word>();
  if (document.errors.length) return words;

  visit(document, {
    Scalar(key, node, parents) {
      const { value, range } = node;
      if (typeof value !== "string" || !range) return;
      if (!needsQuotes(value, key === "key")) return;
      const [start, end] = range;
      const written = text.slice(start, end);
      if (written.includes("\n")) return;

      const path = parents.flatMap((parent, index): (string | number)[] => {
        if (isPair(parent)) return [nameOf(parent.key)];
        if (!isSeq(parent)) return [];
        return [parent.items.indexOf(parents[index + 1] ?? node)];
      });
      const place = JSON.stringify([key === "key", path]);
      words.set(place, { value, written, start, end, path });
    },
  });
  return words;
}

// In a list that got longer, the same word is at another place.
function habit({ value, path }: Word) {
  const field = path.filter((part) => typeof part === "string").at(-1);
  return JSON.stringify([field, value]);
}

// The same text, with quotes around on and such the way the other one has
// them. Next to each other, only what really differs is a difference then.
export function quotesLike(text: string, other: string) {
  if (text === other) return text;
  const words = riskyWords(text);
  if (!words.size) return text;

  const theirs = riskyWords(other);
  const habits = new Map<string, string>();
  for (const word of theirs.values()) habits.set(habit(word), word.written);

  let result = text;
  const lastFirst = [...words].sort(([, a], [, b]) => b.start - a.start);
  for (const [place, word] of lastFirst) {
    const same = theirs.get(place);
    const written =
      same?.value === word.value ? same.written : habits.get(habit(word));
    if (written)
      result = result.slice(0, word.start) + written + result.slice(word.end);
  }
  return result;
}

// The words between these places that miss their quotes. It is about what
// Spook reads as text already, so no value changes.
export function missingQuotes(text: string, start: number, end: number) {
  return [...riskyWords(text).values()]
    .filter((word) => word.start >= start && word.end <= end)
    .filter(({ value, written }) => written === value)
    .map(({ value, start, end }) => ({
      start,
      end,
      text: JSON.stringify(value),
    }));
}
