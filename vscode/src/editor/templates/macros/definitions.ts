import { identifier, tags, type Token } from "../imports.ts";

export type Parameter = {
  name: string;
  start: number;
  end: number;
  // As it is written, so an expression stays one.
  default?: string;
};

export type Macro = {
  name: string;
  start: number;
  end: number;
  parameters: Parameter[];
  // What it does with values that have no name of their own.
  varargs: boolean;
  kwargs: boolean;
};

const opens = /^[([{]$/;
const closes = /^[)\]}]$/;

export function wordEnd({ start, value }: Token) {
  return start + value.length;
}

// Splits what is between two brackets at its own commas. Gives the index of
// the closing bracket too, or nothing when it is not there yet.
export function bracketed(words: Token[], open: number) {
  const parts: Token[][] = [[]];
  let depth = 0;
  for (let index = open + 1; index < words.length; index++) {
    const word = words[index];
    if (closes.test(word.value) && !depth--)
      return { parts: parts.filter((part) => part.length), close: index };

    if (opens.test(word.value)) depth++;
    if (word.value === "," && !depth) parts.push([]);
    else parts[parts.length - 1].push(word);
  }
}

function parameter(source: string, words: Token[]): Parameter | undefined {
  const [name, equals, first] = words;
  if (!identifier.test(name.value)) return;
  return {
    name: name.value,
    start: name.start,
    end: wordEnd(name),
    ...(equals?.value === "=" &&
      first && {
        default: source.slice(first.start, wordEnd(words[words.length - 1])),
      }),
  };
}

// The macros other templates can import from this text. One inside another
// macro is of that macro alone, and of two with one name the last one counts.
export function macroDefinitions(source: string): Macro[] {
  const found = new Map<string, Macro>();
  const inside: (Macro | undefined)[] = [];
  for (const { statement, words } of tags(source)) {
    const [tag, name, bracket] = words;
    if (statement && tag?.value === "endmacro") {
      inside.pop();
      continue;
    }
    if (!statement || tag?.value !== "macro") {
      for (const { value } of words)
        if (value === "varargs" || value === "kwargs")
          for (const macro of inside.slice(-1)) if (macro) macro[value] = true;
      continue;
    }

    const list =
      bracket?.value === "(" && identifier.test(name.value)
        ? bracketed(words, 2)
        : undefined;
    const macro = list && {
      name: name.value,
      start: name.start,
      end: wordEnd(name),
      parameters: list.parts.flatMap((part) => parameter(source, part) ?? []),
      varargs: false,
      kwargs: false,
    };
    if (macro && !inside.length) {
      found.delete(macro.name);
      found.set(macro.name, macro);
    }
    inside.push(macro);
  }
  return [...found.values()];
}
