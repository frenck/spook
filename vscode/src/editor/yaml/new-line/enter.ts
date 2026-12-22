import {
  isCollection,
  isMap,
  isNode,
  isScalar,
  isSeq,
  parseDocument,
  visit,
  type Node,
  type Pair,
} from "yaml";

export type Next = {
  indent: number;
  // Start the next item of a list.
  dash?: boolean;
  // The empty item above ends the list, so it can go.
  ends?: boolean;
};

const leading = /^ *(?:-(?: +|$))*/;

function parsed(text: string) {
  return parseDocument(text, { logLevel: "error", prettyErrors: false });
}

function lineOf(text: string, start: number) {
  const newline = text.indexOf("\n", start);
  return text.slice(start, newline < 0 ? undefined : newline);
}

function column(text: string, offset: number) {
  return offset - (text.lastIndexOf("\n", offset - 1) + 1);
}

// Text that is there already may have an indentation of its own.
function existing(text: string, from: number) {
  const found = /^(?:[ \t]*\r?\n)*( *)\S/.exec(text.slice(from));
  return found?.[1].length ?? 0;
}

// Where the text below | or > has to start, counted from its key or dash.
function belowHeader(text: string, node: Node, parent: number) {
  if (!isScalar(node) || !node.range) return;
  if (node.type !== "BLOCK_LITERAL" && node.type !== "BLOCK_FOLDED") return;
  const header = lineOf(text, node.range[0]);
  const size = /^[|>][-+]?([1-9])/.exec(header)?.[1];
  if (size) return parent + Number(size);
  const found = existing(text, node.range[0] + header.length + 1);
  return found > parent ? found : parent + 2;
}

// The row or the key that starts at this offset.
function startingAt(text: string, offset: number) {
  let pair: Pair | undefined;
  let item: Node | undefined;
  visit(parsed(text), {
    Collection(_, node) {
      if (node.flow) return visit.SKIP;
      if (isSeq(node))
        for (const child of node.items)
          if (isScalar(child) && child.range?.[0] === offset) item = child;
      if (isMap(node))
        for (const child of node.items)
          if (isNode(child.key) && child.key.range?.[0] === offset)
            pair = child;
    },
  });
  return { pair, item };
}

// A key behind a dash or an anchor starts a little further on the line.
function contentStart(line: string) {
  const lead = leading.exec(line)![0].length;
  const props = /^(?:[&!][^\s:]* +)+/.exec(line.slice(lead));
  return { lead, content: lead + (props?.[0].length ?? 0) };
}

// Whether the line above continues a list with an item of its own.
function itemAbove(text: string, lineStart: number, dash: number) {
  const above = text.lastIndexOf("\n", lineStart - 2) + 1;
  return (
    lineStart > 0 && lineOf(text, above).startsWith(" ".repeat(dash) + "- ")
  );
}

// Where to go on after Enter at the end of this line.
export function nextLine(text: string, lineStart: number): Next | undefined {
  const line = lineOf(text, lineStart).replace(/\r$/, "");
  const { lead, content } = contentStart(line);
  const dash = line.slice(0, lead).lastIndexOf("-");

  if (/^ *- *$/.test(line)) {
    // Enter on an empty item, right below another one, means this was it.
    if (!itemAbove(text, lineStart, dash)) return;
    const seq = listAt(text, lineStart + dash);
    return seq === undefined ? undefined : { indent: seq, ends: true };
  }

  const { pair, item } = startingAt(text, lineStart + content);
  if (item?.range) {
    const below = belowHeader(text, item, dash);
    if (below !== undefined) return { indent: below };
    const [start, end] = item.range;
    // An item over several lines may not be finished.
    if (end === start || end > lineStart + line.length) return;
    return { indent: dash, dash: true };
  }

  if (!pair) return;
  const { key, value } = pair;
  // Without a space behind its colon, a key runs on into the next line. Its
  // value then says nothing about this one.
  if (isNode(key) && key.range && key.range[1] > lineStart + line.length)
    return;
  if (isNode(value) && value.range) {
    const below = belowHeader(text, value, lead);
    if (below !== undefined) return { indent: below };
    const [start, end] = value.range;
    const empty = isScalar(value) && value.value === null && start === end;
    if (!empty && start <= lineStart + line.length) {
      // The value is complete: go on with the next key.
      if (isCollection(value) && !value.flow) return;
      return end <= lineStart + line.length ? { indent: lead } : undefined;
    }
    if (isCollection(value)) return { indent: column(text, start) };
  }
  return { indent: lead + 2 };
}

// The column of the key that holds the list with a dash at this offset.
function listAt(text: string, dash: number) {
  let found: number | undefined;
  visit(parsed(text), {
    Pair(_, { key, value }) {
      if (!isSeq(value) || value.flow || !value.range) return;
      const [start, , end] = value.range;
      if (start > dash || dash > end) return;
      if (column(text, start) !== column(text, dash)) return;
      if (isNode(key) && key.range) found = column(text, key.range[0]);
    },
  });
  return found;
}

function problems(text: string) {
  return parsed(text).errors.length;
}

// Behind the last key of a row, the next thing to type is often a new row. A
// dash there cannot be right, so find the list it belongs to.
export function dashColumn(text: string, lineStart: number) {
  const line = lineOf(text, lineStart).replace(/\r$/, "");
  const typed = /^( +)-(?: +(.*))?$/.exec(line);
  if (!typed) return;
  const own = typed[1].length;
  const end = lineStart + line.length;
  const at = (indent: number) =>
    text.slice(0, lineStart) +
    " ".repeat(indent) +
    "- " +
    (typed[2] || "x") +
    text.slice(end);

  const before = problems(text.slice(0, lineStart) + text.slice(end));
  if (problems(at(own)) <= before) return;

  let limit = own;
  const above = text.slice(0, lineStart).split("\n").reverse();
  for (const candidate of above) {
    if (!candidate.trim()) continue;
    const indent = candidate.search(/\S/);
    if (indent >= limit) continue;
    limit = indent;
    if (/^ *-(?: |$)/.test(candidate) && problems(at(indent)) <= before)
      return indent;
  }
}
