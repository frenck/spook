// A line of YAML, by what stands on it. What is inside a block of text, or
// inside quotes or brackets that go on over several lines, is never looked at.
export type Line = {
  // Without its line break.
  text: string;
  start: number;
  indent: number;
  kind: "empty" | "text" | "inside" | "key" | "item" | "glued" | "other";
  // Where the content behind the dash of an item starts.
  column: number;
  // The name of the key on this line, also of the first one behind a dash.
  key?: string;
  // The key has nothing behind it, so its value is on the lines below.
  open?: boolean;
  // The line starts a block of text.
  block?: boolean;
};

const keyOf =
  /^("[^"\n]*"|'[^'\n]*'|[^\s"'#[\]{},&*!|>%@`-][^\s:#]*(?: [^\s:#]+){0,3}|-[A-Za-z_][^\s:#]*) *:(?=\s|$)/;
const blockHeader = /(?:^|\s)[|>](?:[-+]?[1-9]?|[1-9][-+])$/;

type State = { quote?: string; depth: number };

// Follows quotes and brackets over one line, and says where its comment is.
function scan(text: string, from: number, state: State) {
  let start = true;
  for (let at = from; at < text.length; at++) {
    const char = text[at];
    if (state.quote) {
      if (char === "\\" && state.quote === '"') at++;
      else if (char === state.quote) {
        if (char === "'" && text[at + 1] === "'") at++;
        else state.quote = undefined;
      }
      start = false;
      continue;
    }
    if (char === "#" && (at === 0 || /\s/.test(text[at - 1]))) return at;
    if (/\s/.test(char)) {
      start ||= /[:,-]/.test(text[at - 1] ?? "");
      continue;
    }
    if (start && (char === '"' || char === "'")) state.quote = char;
    else if (char === "[" || char === "{") {
      if (start || state.depth) state.depth++;
      start = true;
      continue;
    } else if (state.depth && (char === "]" || char === "}")) state.depth--;
    else if (state.depth && char === ",") {
      start = true;
      continue;
    }
    start = false;
  }
  return text.length;
}

export function readLines(text: string): Line[] {
  const lines: Line[] = [];
  const state: State = { depth: 0 };
  // The indentation that a block of text has to be deeper than.
  let above: number | undefined;
  let offset = 0;

  for (const raw of text.split("\n")) {
    const written = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const indent = written.search(/[^ ]/);
    const line: Line = {
      text: written,
      start: offset,
      indent: Math.max(indent, 0),
      column: Math.max(indent, 0),
      kind: "other",
    };
    offset += raw.length + 1;
    lines.push(line);

    if (above !== undefined) {
      if (indent < 0 || indent > above) {
        line.kind = "text";
        continue;
      }
      above = undefined;
    }
    if (state.quote || state.depth) {
      line.kind = "inside";
      scan(written, 0, state);
      continue;
    }
    if (indent < 0 || written[indent] === "#") {
      line.kind = "empty";
      continue;
    }

    // A dash can have another one behind it, for a list in a list.
    const dashes = /^(?:-(?: +|$))*/.exec(written.slice(indent))?.[0] ?? "";
    if (dashes) {
      line.kind = "item";
      line.column = indent + dashes.length;
    }
    const content = written.slice(line.column);
    const key = keyOf.exec(content);
    if (key) {
      line.key = key[1].replace(/^["']|["']$/g, "");
      if (!dashes) line.kind = "key";
    }
    if (!dashes && /^-[A-Za-z_"'{]/.test(content)) line.kind = "glued";

    const from = line.column + (key?.[0].length ?? 0);
    const end = scan(written, from, state);
    const value = written.slice(from, end).trim();
    line.open = (!!key || !!dashes) && !value.replace(/^[&!]\S+/, "").trim();
    line.block = blockHeader.test(value);
    if (line.block) above = key ? line.column : line.indent;
  }
  return lines;
}

// The lines that belong to this one, because they are deeper.
export function below(lines: Line[], index: number, column: number) {
  let end = index + 1;
  let last = end;
  for (; end < lines.length; end++) {
    const { kind, indent } = lines[end];
    if (kind === "empty") continue;
    // A block of text can end with empty lines. Those say nothing.
    if (kind === "text" && !lines[end].text.trim()) continue;
    if (kind !== "inside" && kind !== "text" && indent <= column) break;
    last = end + 1;
  }
  return last;
}
