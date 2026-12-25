const kinds = {
  "{#": "comment",
  "{{": "expression",
  "{%": "statement",
} as const;

// What stands between the braces, in pieces. A text in quotes is one of them.
export type Word = { value: string; start: number };

export type Tag = {
  kind: (typeof kinds)[keyof typeof kinds];
  start: number;
  // After its last brace.
  end: number;
  // Without the sign that takes away spaces. A comment has none.
  words: Word[];
  // A tag can be typed only halfway, or a raw block has no end yet. What comes
  // after it can then be anything.
  finished: boolean;
};

export const pairs = new Map([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
]);
export const closes = /^[)\]}]$/;
export const identifier = /^[_\p{ID_Start}][_\p{ID_Continue}]*$/u;

// The words from here to the end of the tag, and where that is. Nothing when
// the tag does not end.
function wordsUntil(source: string, from: number, close: string) {
  const token =
    /\s+|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[_\p{ID_Start}][_\p{ID_Continue}]*|0[xX][\da-fA-F_]+|0[bBoO][\d_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?[\d_]+)?|./suy;
  const words: Word[] = [];
  // The closing brackets that still have to come.
  const brackets: (string | undefined)[] = [];
  let first: { start: number; count: number } | undefined;
  token.lastIndex = from;
  for (;;) {
    const start = token.lastIndex;
    if (source.startsWith(close, start)) {
      if (!brackets.length) return { words, end: start + 2 };
      // Two dictionaries can end here, and then the tag goes on.
      first ??= { start, count: words.length };
    }

    const value = token.exec(source)?.[0];
    const isHalf = !value || value === '"' || value === "'";
    const isWrong = isHalf || (closes.test(value) && brackets.pop() !== value);
    // It does not go on, so a bracket is missing. The tag ended there.
    if (isWrong && first)
      return { words: words.slice(0, first.count), end: first.start + 2 };
    if (isHalf) return;

    if (pairs.has(value)) brackets.push(pairs.get(value));
    if (!/^\s/.test(value)) words.push({ value, start });
  }
}

// Statements that give no name another meaning. Behind another one, like a set,
// a for or an import, there is no telling what a name stands for.
export const bindsNothing = new Set(["if", "elif", "else", "endif", "do"]);

function commentUntil(
  source: string,
  from: number,
): { words: Word[]; end: number } | undefined {
  const close = source.indexOf("#}", from);
  if (close >= 0) return { words: [], end: close + 2 };
}

// Every tag of a template, in order. Behind one that is not finished, this
// goes on with what else looks like a tag. In a raw block nothing does.
export function* everyTag(source: string): Generator<Tag> {
  const opening = /\{[#%{]/g;
  let match;
  while ((match = opening.exec(source))) {
    const start = match.index;
    const inside = opening.lastIndex;
    const kind = kinds[match[0] as keyof typeof kinds];
    const read =
      kind === "comment"
        ? commentUntil(source, inside)
        : wordsUntil(source, inside, kind === "statement" ? "%}" : "}}");
    if (!read) {
      yield { kind, start, end: source.length, words: [], finished: false };
      opening.lastIndex = start + 1;
      continue;
    }

    const { end } = read;
    let { words } = read;
    if (words[0]?.start === inside && /^[-+]$/.test(words[0].value))
      words = words.slice(1);
    opening.lastIndex = end;
    if (kind !== "statement" || words[0]?.value !== "raw") {
      yield { kind, start, end, words, finished: true };
      continue;
    }

    const last = /\{%[-+]?\s*endraw\s*[-+]?%\}/g;
    last.lastIndex = end;
    const closing = last.exec(source);
    yield { kind, start, end, words, finished: !!closing };
    if (!closing) return;
    opening.lastIndex = closing.index;
  }
}

// The expressions and statements of a template, up to one that is not
// finished.
export function* tags(source: string): Generator<Tag> {
  for (const tag of everyTag(source)) {
    if (!tag.finished) return;
    if (tag.kind !== "comment") yield tag;
  }
}

export function readsToTheEnd(source: string) {
  for (const { finished } of everyTag(source)) if (!finished) return false;
  return true;
}
