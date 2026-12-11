/**
 * Where a place in YAML sits: the value of which key, or a new key in which
 * mapping, and the mappings around it.
 *
 * Read from the lines and their indentation, the way a person reads YAML.
 * Not from the syntax tree: while somebody types, the tree is unfinished,
 * and an empty line under `data:` belongs to no node at all. The tree does
 * tell what the lines cannot, like whether a place sits in a quoted string,
 * a template or a comment. `action-help.ts` asks it that first.
 *
 * Only block mappings and lists, the way Home Assistant writes YAML. What
 * the lines cannot place for sure gives nothing: a flow collection
 * (`{a: 1}`), a key with an anchor or a tag on its line (`data: &d`), a
 * complex key (`? a`). Missing a completion is fine, a wrong one is not.
 * The text of a block scalar, or of a quoted string over several lines, is
 * no structure, and each document after a `---` stands on its own.
 */

/** One line of YAML that holds something. */
export interface YamlLine {
  /** Where the line starts in the text. */
  start: number;
  /** The spaces before the first `-` or the key. */
  indent: number;
  /** The column of the last `- ` of the line, -1 without one. */
  dash: number;
  /** The column the key, or the scalar, starts at: after every `- `. */
  column: number;
  key?: string;
  keyFrom: number;
  keyTo: number;
  /** What follows the key on the line, or the whole scalar, unquoted. */
  value: string;
  valueFrom: number;
  valueTo: number;
  /**
   * The value goes on on the lines below: a plain scalar with deeper lines
   * after it, or a quoted string or a flow collection left open. The line
   * holds only its start, never the whole value.
   */
  goesOn?: boolean;
}

/** A block mapping: its keys, and the key it is the value of. */
export interface YamlMapping {
  entries: Map<string, YamlLine>;
  /**
   * The line of the key this mapping is the value of. For the mapping of a
   * list item, the key that holds the list. None at the top.
   */
  parent?: YamlLine;
  /** Whether the mapping is an item of a list. */
  item: boolean;
}

/** Where the cursor is: on a new key of a mapping, or on a value. */
export interface YamlPlace {
  kind: "key" | "value";
  /** Where what is typed starts, and what is typed up to the cursor. */
  from: number;
  typed: string;
  /** For a value, its key. */
  key?: string;
  /**
   * Whether what is completed needs a space before it, right after the
   * colon of its key, or after it, before a comment that follows the
   * cursor without one.
   */
  spaceBefore: boolean;
  spaceAfter: boolean;
  /** The mapping the place is in. */
  mapping: YamlMapping;
  /** The lines of the text, for `parentMapping`. */
  lines: (YamlLine | undefined)[];
}

type Quote = "'" | '"';

const MARKERS = /^( *)((?:-(?: +|$))*)/;

// A plain or quoted key, then a colon at the end or before a space. A
// plain key takes a run of spaces whole, and only with more after it: a
// long run without a colon is then read once, not again at every space.
const KEY =
  /^([^\s#'"[\]{},&*!|>%@`?](?:[^#\s]|[ \t]+(?=[^\s#]))*?|"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')[ \t]*:(?=[ \t]|$)/;

// One space before the `#` is enough: what is left is trimmed. More, and a
// long run of spaces is read again from every one of them.
const COMMENT = /(?:^|[ \t])#.*$/;

// The anchors and tags a value can start with, like `&d` or `!input`.
const PROPERTIES = /^(?:[&!]\S*(?:[ \t]+|$))*/;

// A line that starts or ends a document.
const DOCUMENT_MARKER = /^(?:---|\.\.\.)(?:[ \t]|$)/;

// The escapes of a double quoted string with one character after the
// backslash. The `\x`, `\u` and `\U` ones carry their code point.
const ESCAPES: Record<string, string> = {
  "0": "\0",
  a: "\x07",
  b: "\b",
  t: "\t",
  "\t": "\t",
  n: "\n",
  v: "\v",
  f: "\f",
  r: "\r",
  e: "\x1b",
  " ": " ",
  '"': '"',
  "/": "/",
  "\\": "\\",
  N: "\x85",
  _: "\xa0",
  L: "\u2028",
  P: "\u2029",
};

/** One escape of a double quoted string as its character. */
function escapedCharacter(
  escape: string,
  code: string | undefined,
  character: string,
): string {
  if (code === undefined) {
    return character in ESCAPES ? ESCAPES[character] : escape;
  }
  const point = parseInt(code, 16);
  return point <= 0x10ffff ? String.fromCodePoint(point) : escape;
}

/** A quoted scalar as the text it holds, anything else as it is. */
function unquote(value: string): string {
  if (/^'(?:[^']|'')*'$/.test(value)) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  if (/^"(?:[^"\\]|\\.)*"$/.test(value)) {
    return value
      .slice(1, -1)
      .replace(
        /\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|(.))/g,
        (
          escape,
          byte: string | undefined,
          short: string | undefined,
          long: string | undefined,
          character: string,
        ) => escapedCharacter(escape, byte ?? short ?? long, character),
      );
  }
  return value;
}

/**
 * Where the quoted string opening at `start` of `text` closes, just past
 * its quote, or -1 when it goes on past the end. In single quotes `''` is a
 * quote, in double quotes `\"` is.
 */
function quoteEnd(text: string, start: number, quote: Quote): number {
  for (let at = start + 1; at < text.length; at++) {
    if (quote === '"' && text[at] === "\\") {
      at++;
    } else if (text[at] === quote) {
      if (quote === "'" && text[at + 1] === "'") {
        at++;
      } else {
        return at + 1;
      }
    }
  }
  return -1;
}

/**
 * How deep the flow collections (`[` and `{`) are at the end of `text`,
 * when they were `depth` deep at its start. Quoted strings in them are
 * skipped, a comment ends the line. A quoted string left open: there is no
 * telling, and it counts as never closing. A quote inside a plain scalar,
 * like the one of `[Bob's light]`, opens nothing: a string starts only
 * where a scalar can, at the start of the line or after `[`, `{`, `,`, `:`
 * or `?`, and after an anchor or a tag there.
 */
function flowDepth(text: string, depth: number): number {
  let previous: string | undefined;
  for (let at = 0; at < text.length && depth > 0; at++) {
    const character = text[at];
    if (/\s/.test(character)) {
      continue;
    }

    const boundary = previous === undefined || "[{,:?".includes(previous);
    if (boundary && (character === "&" || character === "!")) {
      // An anchor or a tag comes before its scalar, like `&label 'x[y'`:
      // a quote after it still starts a string. A verbatim tag, like
      // `!<tag:a,b>`, ends at its `>`.
      const verbatim = text.startsWith("!<", at) ? text.indexOf(">", at) : -1;
      if (verbatim >= 0) {
        at = verbatim;
      }
      while (at + 1 < text.length && !/[\s,[\]{}]/.test(text[at + 1])) {
        at++;
      }
      continue;
    }

    previous = character;
    if ((character === "'" || character === '"') && boundary) {
      const end = quoteEnd(text, at, character);
      if (end < 0) {
        return Infinity;
      }
      at = end - 1;
    } else if (character === "#" && (at === 0 || /\s/.test(text[at - 1]))) {
      break;
    } else if (character === "[" || character === "{") {
      depth++;
    } else if (character === "]" || character === "}") {
      depth--;
    }
  }
  return depth;
}

/** One line read, and what its value leaves open, if anything. */
interface ReadLine {
  line?: YamlLine;
  /** A quoted value that goes on on the next lines. */
  openQuote?: Quote;
  /** How deep a flow collection that goes on on the next lines is. */
  openFlow: number;
  /** A block scalar (`|` or `>`) starts after this line. */
  block: boolean;
  /** A plain scalar that deeper lines below go on with. */
  plain: boolean;
}

/** One line: no `line` for a blank one or a comment. */
function readLine(text: string, start: number): ReadLine {
  const [markers, indentation, dashes] = MARKERS.exec(text)!;
  // A comment right after the `- ` of a list item hides nothing: the item
  // still starts there, its mapping on the lines below.
  const rest = text.slice(markers.length).replace(/^#.*$/, "");
  if (!rest.trim() && !dashes) {
    return { block: false, plain: false, openFlow: 0 };
  }

  const indent = indentation.length;
  const column = markers.length;
  const dash = dashes ? indent + dashes.lastIndexOf("-") : -1;

  const key = KEY.exec(rest);
  const keyEnd = key ? key[0].length : 0;
  const afterKey = rest.slice(keyEnd);
  const valueOffset = keyEnd + afterKey.length - afterKey.trimStart().length;
  const raw = rest.slice(valueOffset);

  // A quoted value ends at its quote, whatever comes after it: a `#` inside
  // the quotes is no comment.
  let value = raw.replace(COMMENT, "").trimEnd();
  let openQuote: Quote | undefined;
  let openFlow = 0;
  const [properties] = PROPERTIES.exec(raw)!;
  const first = raw[properties.length];
  if (first === "'" || first === '"') {
    const end = quoteEnd(raw, properties.length, first);
    if (end < 0) {
      openQuote = first;
      value = raw.trimEnd();
    } else {
      value = raw.slice(0, end);
    }
  } else if (first === "[" || first === "{") {
    // Only its depth matters: a value at all keeps the key from holding
    // the lines below.
    openFlow = flowDepth(raw.slice(properties.length + 1), 1);
  }

  const scalar = raw.slice(properties.length);
  const valueFrom = start + column + valueOffset;
  return {
    line: {
      start,
      indent,
      dash,
      column,
      key: key ? unquote(key[1].trimEnd()) : undefined,
      keyFrom: start + column,
      keyTo: start + column + (key ? key[1].trimEnd().length : 0),
      value: unquote(value),
      valueFrom,
      valueTo: valueFrom + value.length,
    },
    openQuote,
    openFlow,
    block: /^[|>]/.test(scalar),
    // Not only an anchor, a tag or a comment, like `data: &d # shared`: a
    // mapping below that is its value.
    plain: /^[^|>'"[{]/.test(scalar.replace(COMMENT, "").trim()),
  };
}

/** The lines of a text, and which of them are text rather than structure. */
interface ReadText {
  lines: (YamlLine | undefined)[];
  /**
   * The numbers of the lines that are the text of a block scalar, of a
   * quoted string or of a flow collection, or lie outside the document
   * asked about. A place on one
   * of those is no place.
   */
  hidden: Set<number>;
}

/**
 * Every line of the text, by its number from 0. Blank lines, comments, the
 * text of block scalars (`|` and `>`), and quoted strings and flow
 * collections over several lines are undefined: none of them is structure. With `around`, only the
 * lines of the document that line is in: the rest is undefined too.
 */
export function readLines(
  text: string,
  around?: number,
): (YamlLine | undefined)[] {
  return readText(text, around).lines;
}

function readText(text: string, around?: number): ReadText {
  const lines: (YamlLine | undefined)[] = [];
  const hidden = new Set<number>();
  // The lines of a block scalar are deeper than this column, and so are the
  // lines a plain scalar goes on on, like `description: first` with
  // `  "and more` below it.
  let blockColumn = -1;
  let plainColumn = -1;
  // The line the plain scalar starts on, told when it goes on.
  let plainLine: YamlLine | undefined;
  // The quote of a string, or the depth of a flow collection, that goes on
  // to the next line.
  let openQuote: Quote | undefined;
  let openFlow = 0;
  // Where the document of line `around` starts and ends.
  let documentStart = 0;
  let documentEnd = Infinity;

  let start = 0;
  for (const [number, lineText] of text.split("\n").entries()) {
    const lineStart = start;
    start += lineText.length + 1;

    if (openQuote) {
      // Read on as if the line started inside the string.
      const end = quoteEnd(openQuote + lineText, 0, openQuote);
      openQuote = end < 0 ? openQuote : undefined;
      lines.push(undefined);
      hidden.add(number);
      continue;
    }

    if (openFlow > 0) {
      openFlow = flowDepth(lineText, openFlow);
      lines.push(undefined);
      hidden.add(number);
      continue;
    }

    const read = readLine(lineText, lineStart);
    if (blockColumn >= 0 && (!read.line || read.line.indent > blockColumn)) {
      lines.push(undefined);
      hidden.add(number);
      continue;
    }
    blockColumn = -1;

    // A blank line is where the next key gets typed, far more often than
    // a plain scalar goes on after one: it is left as it is.
    if (read.line && plainColumn >= 0) {
      if (read.line.indent > plainColumn) {
        plainLine!.goesOn = true;
        lines.push(undefined);
        hidden.add(number);
        continue;
      }
      plainColumn = -1;
      plainLine = undefined;
    }

    if (DOCUMENT_MARKER.test(lineText)) {
      lines.push(undefined);
      hidden.add(number);
      if (around !== undefined && number <= around) {
        documentStart = number + 1;
      } else if (around !== undefined && documentEnd === Infinity) {
        documentEnd = number;
      }
      continue;
    }

    lines.push(read.line);
    openQuote = read.openQuote;
    openFlow = read.openFlow;
    if (read.line && (openQuote || openFlow > 0)) {
      read.line.goesOn = true;
    }
    if (read.line && (read.block || read.plain)) {
      // A key's text is deeper than its key, a list item's than its `-`.
      const column =
        read.line.key !== undefined ? read.line.column : read.line.dash;
      if (read.block) {
        blockColumn = column;
      } else {
        plainColumn = column;
        plainLine = read.line;
      }
    }
  }

  // Only the document the line asked about.
  for (const number of lines.keys()) {
    if (number < documentStart || number >= documentEnd) {
      lines[number] = undefined;
      hidden.add(number);
    }
  }

  return { lines, hidden };
}

/** A list item with nothing on the line of its `-`, or only a comment. */
function isEmptyItem(line: YamlLine): boolean {
  return line.dash >= 0 && line.key === undefined && !line.value;
}

/**
 * What one walk over all the lines of a text has worked out already, to
 * use again: the items of a long list share their holder, and the keys of
 * a mapping their mapping. Only for the same lines, read once.
 */
export interface YamlCache {
  holders: Map<string, YamlLine | undefined>;
  mappings: Map<string, YamlMapping | undefined>;
  numbers: Map<YamlLine, number>;
}

export function newYamlCache(): YamlCache {
  return { holders: new Map(), mappings: new Map(), numbers: new Map() };
}

/** The key line that holds the list whose items start at column `dash`. */
function listHolder(
  lines: (YamlLine | undefined)[],
  index: number,
  dash: number,
  cache?: YamlCache,
): YamlLine | undefined {
  const key = `${index}:${dash}`;
  if (cache?.holders.has(key)) {
    return cache.holders.get(key);
  }

  let holder: YamlLine | undefined;
  for (let at = index - 1; at >= 0; at--) {
    const line = lines[at];
    // An item before in the same list, whose holder is known: the walk up
    // from here is the walk up from that item, so it is this one's too.
    // Not worked out for it here: a long run of items nobody asked about,
    // like templates, would go as deep in the stack.
    const known = cache?.holders.has(`${at}:${dash}`);
    if (line && line.indent === dash && line.dash === dash && known) {
      holder = cache!.holders.get(`${at}:${dash}`);
      break;
    }
    if (
      !line ||
      line.indent > dash ||
      (line.indent === dash && line.dash === dash)
    ) {
      // Inside an item before, or that item itself.
      continue;
    }

    // `actions:` with its items on its own column is fine YAML too.
    const holds =
      line.key !== undefined &&
      !line.value &&
      (line.column < dash || (line.column === dash && line.dash < 0));
    holder = holds ? line : undefined;
    break;
  }

  cache?.holders.set(key, holder);
  return holder;
}

/**
 * The mapping that a key at `column` on line `index` is in, read up and down
 * from there. Undefined where the lines say something else than a mapping,
 * or something unclear: then there is nothing to offer.
 */
export function mappingAt(
  lines: (YamlLine | undefined)[],
  index: number,
  column: number,
  dash: number,
  cache?: YamlCache,
): YamlMapping | undefined {
  if (!cache) {
    return readMapping(lines, index, column, dash);
  }

  const key = `${index}:${column}:${dash}`;
  if (cache.mappings.has(key)) {
    return cache.mappings.get(key);
  }

  const read = { shareable: true };
  const mapping = readMapping(lines, index, column, dash, cache, read);
  cache.mappings.set(key, mapping);

  // Every other key of the mapping on its column would read the very same
  // mapping: the walk up and down from it passes the same lines, to the
  // same ends. One object for all of them, instead of a copy per key. Not
  // when the read says otherwise (see readMapping), and not from a line
  // without a key: the walk up from a key gives up on such a line.
  if (mapping && read.shareable && lines[index]?.key !== undefined) {
    for (const entry of mapping.entries.values()) {
      if (entry.dash < 0 && entry.column === column) {
        const number = lineNumber(lines, entry, cache);
        const entryKey = `${number}:${column}:-1`;
        if (number >= 0 && !cache.mappings.has(entryKey)) {
          cache.mappings.set(entryKey, mapping);
        }
      }
    }
  }
  return mapping;
}

function readMapping(
  lines: (YamlLine | undefined)[],
  index: number,
  column: number,
  dash: number,
  cache?: YamlCache,
  read?: { shareable: boolean },
): YamlMapping | undefined {
  const mapping: YamlMapping = { entries: new Map(), item: false };
  const add = (line: YamlLine) => {
    if (line.key === undefined) {
      return;
    }

    // A key written twice: which of the two the mapping holds depends on
    // the line it was read from.
    if (mapping.entries.has(line.key)) {
      if (read) {
        read.shareable = false;
      }
      return;
    }
    mapping.entries.set(line.key, line);
  };

  const own = lines[index];
  if (own) {
    add(own);
  }

  // Up, to the first key of the mapping and what holds it. The first line
  // of a list item starts its mapping.
  if (dash >= 0) {
    mapping.item = true;
    mapping.parent = listHolder(lines, index, dash, cache);
  } else {
    for (let at = index - 1; at >= 0; at--) {
      const line = lines[at];
      if (!line || line.indent > column) {
        continue;
      }

      // A list in the value of a key before, on the column of that key.
      if (line.indent === column && line.dash === column) {
        continue;
      }

      // A `-` with nothing after it, or only a comment: the list item this
      // mapping is, written on the lines below it.
      if (line.dash >= 0 && line.dash < column && isEmptyItem(line)) {
        mapping.item = true;
        mapping.parent = listHolder(lines, at, line.dash, cache);
        break;
      }

      if (line.column === column) {
        if (line.key === undefined) {
          return undefined;
        }
        add(line);
        if (line.dash >= 0) {
          mapping.item = true;
          mapping.parent = listHolder(lines, at, line.dash, cache);
          break;
        }
        continue;
      }

      // Less deep: the key this mapping is the value of, if it has none on
      // its line. Anything else, and the place is not what it looks like.
      if (line.column < column && line.key !== undefined && !line.value) {
        mapping.parent = line;
        break;
      }
      return undefined;
    }
  }

  // Down, to the last key of the mapping.
  for (let at = index + 1; at < lines.length; at++) {
    const line = lines[at];
    if (!line || line.indent > column) {
      continue;
    }
    if (line.indent < column) {
      break;
    }
    if (line.dash === column) {
      continue;
    }
    if (line.key === undefined) {
      return undefined;
    }

    // A list in a list, like `- - c: 1`, on the column: taken here, but the
    // walk up gives up on it. A key below it reads no mapping at all, so it
    // cannot have this one.
    if (line.dash >= 0 && read) {
      read.shareable = false;
    }
    add(line);
  }

  return mapping;
}

/** The mapping that holds the key of a mapping, if that is one. */
export function parentMapping(
  lines: (YamlLine | undefined)[],
  mapping: YamlMapping,
  cache?: YamlCache,
): YamlMapping | undefined {
  const parent = mapping.parent;
  if (!parent) {
    return undefined;
  }

  const index = cache
    ? lineNumber(lines, parent, cache)
    : lines.indexOf(parent);
  // The first key of a list item has the `-` of the item.
  return mappingAt(lines, index, parent.column, parent.dash, cache);
}

/** Where a line is in the lines, found once a walk. */
export function lineNumber(
  lines: (YamlLine | undefined)[],
  line: YamlLine,
  cache: YamlCache,
): number {
  if (!cache.numbers.size) {
    for (const [number, each] of lines.entries()) {
      if (each) {
        cache.numbers.set(each, number);
      }
    }
  }
  return cache.numbers.get(line) ?? -1;
}

// Deeper than this, and the walk up gives up.
const MAX_DEPTH = 50;

/**
 * The keys of the mappings around a mapping, the nearest first. Undefined
 * when the walk up does not reach the top: a mapping around it the lines
 * do not make clear, or more of them than `MAX_DEPTH`.
 */
export function ancestorKeys(
  lines: (YamlLine | undefined)[],
  mapping: YamlMapping,
  cache?: YamlCache,
): string[] | undefined {
  const keys: string[] = [];
  let current: YamlMapping | undefined = mapping;
  while (current.parent) {
    if (keys.length === MAX_DEPTH) {
      return undefined;
    }
    keys.push(current.parent.key!);

    current = parentMapping(lines, current, cache);
    if (!current) {
      return undefined;
    }
  }
  return keys;
}

/**
 * The place at the cursor, when it is the start of a key or of a plain
 * value, with only spaces or a comment after it on the line. Anything else:
 * undefined.
 */
export function placeAt(text: string, position: number): YamlPlace | undefined {
  const lineStart = text.lastIndexOf("\n", position - 1) + 1;
  const newline = text.indexOf("\n", position);
  const lineEnd = newline < 0 ? text.length : newline;

  // After the cursor: nothing, or a comment. A `#` is one after a space or
  // at the start of the line, right at the cursor too: what is completed
  // then brings a space along. Behind text, like `li#tag`, it is part of
  // the value.
  const before = text.slice(lineStart, position);
  const after = text.slice(position, lineEnd);
  const spaceAfter = after.startsWith("#") && /(?:^|[ \t])$/.test(before);
  if (!spaceAfter && !/^(?:[ \t]*|[ \t]+#.*)$/.test(after)) {
    return undefined;
  }

  const index = text.slice(0, lineStart).split("\n").length - 1;
  const { lines, hidden } = readText(text, index);
  if (hidden.has(index)) {
    return undefined;
  }

  // A key being typed: only spaces, `- ` and a word before the cursor. Not
  // a lone `-`: that is a list item being started.
  const typingKey = /^( *)((?:- +)*)(\w[\w-]*)?$/.exec(before);
  if (typingKey) {
    const [, indentation, dashes, typed = ""] = typingKey;
    const column = indentation.length + dashes.length;
    const dash = dashes ? indentation.length + dashes.lastIndexOf("-") : -1;
    // The line itself is no key yet: read the mapping without it.
    const others = lines.slice();
    others[index] = undefined;
    const mapping = mappingAt(others, index, column, dash);
    return mapping
      ? {
          kind: "key",
          from: position - typed.length,
          typed,
          mapping,
          lines,
          // A field brings its `: ` along.
          spaceBefore: false,
          spaceAfter: false,
        }
      : undefined;
  }

  // A value being typed, right after its key: plain, nothing quoted.
  const line = lines[index];
  if (line?.key === undefined || position < line.valueFrom) {
    return undefined;
  }
  const typed = text.slice(line.valueFrom, position);
  if (!/^[\w.-]*$/.test(typed)) {
    return undefined;
  }
  const mapping = mappingAt(lines, index, line.column, line.dash);
  return mapping
    ? {
        kind: "value",
        from: line.valueFrom,
        typed,
        key: line.key,
        mapping,
        lines,
        // `action:` at the end of the line has no space after its colon.
        spaceBefore: text[line.valueFrom - 1] === ":",
        spaceAfter,
      }
    : undefined;
}

/**
 * What is under the mouse: a key, or the value of one, with the mapping it
 * is in. Undefined between them.
 */
export function tokenAt(
  text: string,
  position: number,
):
  | {
      kind: "key" | "value";
      from: number;
      to: number;
      line: YamlLine;
      mapping: YamlMapping;
      lines: (YamlLine | undefined)[];
    }
  | undefined {
  const index = text.slice(0, position).split("\n").length - 1;
  const lines = readLines(text, index);
  const line = lines[index];
  if (line?.key === undefined) {
    return undefined;
  }

  let kind: "key" | "value";
  let from: number;
  let to: number;
  if (position >= line.keyFrom && position < line.keyTo) {
    [kind, from, to] = ["key", line.keyFrom, line.keyTo];
  } else if (position >= line.valueFrom && position < line.valueTo) {
    [kind, from, to] = ["value", line.valueFrom, line.valueTo];
  } else {
    return undefined;
  }

  const mapping = mappingAt(lines, index, line.column, line.dash);
  return mapping ? { kind, from, to, line, mapping, lines } : undefined;
}
