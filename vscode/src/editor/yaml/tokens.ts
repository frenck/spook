import { CST, Lexer, LineCounter, Parser } from "yaml";

type Tokens = {
  readonly tokens: readonly CST.Token[];
  readonly lineStarts: readonly number[];
  // What it takes in memory, by estimate.
  readonly bytes: number;
};

// Room for a file and an automation in it, of twenty thousand lines each.
const mostBytes = 56 * 1024 * 1024;
// A shorter text is read before it is found.
const fewestCharacters = 1_000;

const recent = new Map<string, Tokens>();
let kept = 0;

// The tokens of a text. After an edit many parts of Spook read the same text,
// each in a way of its own. Most of the time of that goes into the tokens, and
// those are the same for all of them. Making a tree of them does not change
// them, so every reader still gets its own tree.
export function tokensOf(text: string): Tokens {
  const known = recent.get(text);
  if (known) {
    // The text that was not read for the longest time goes first.
    recent.delete(text);
    recent.set(text, known);
    return known;
  }

  const read = readTokens(text);
  if (text.length >= fewestCharacters) keep(text, read);
  return read;
}

// What the parser of the package does with a text, weighing every piece.
function readTokens(text: string): Tokens {
  const lines = new LineCounter();
  lines.addNewLine(0);
  const parser = new Parser(lines.addNewLine);
  const tokens: CST.Token[] = [];
  let bytes = 2 * text.length;
  for (const piece of new Lexer().lex(text)) {
    bytes += bytesOf(piece);
    for (const token of parser.next(piece)) tokens.push(token);
  }
  tokens.push(...parser.end());
  return { tokens, lineStarts: lines.lineStarts, bytes };
}

// The length of a text says little: a list of zeros takes eight times what an
// automation of the same length does. So this is measured for each kind of
// piece, and a bit high for the YAML that people write.
function bytesOf(piece: string) {
  // Only announces that the next piece is a value.
  if (piece === CST.SCALAR) return 0;

  switch (CST.tokenType(piece)) {
    case "space":
    case "newline":
    case "comment":
      return 80;
    // Starts a new item, with lists of its own.
    case "comma":
      return 600;
    default:
      return 360;
  }
}

function keep(text: string, read: Tokens) {
  // It would push everything else out, and then not fit either.
  if (read.bytes > mostBytes) return;

  recent.set(text, read);
  kept += read.bytes;
  for (const [old, { bytes }] of recent) {
    if (kept <= mostBytes) return;
    recent.delete(old);
    kept -= bytes;
  }
}

// A text that changed or closed is not read again.
export function forgetTokens() {
  recent.clear();
  kept = 0;
}
