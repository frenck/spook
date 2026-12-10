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
 * Only block mappings and lists, the way Home Assistant writes YAML. Flow
 * collections (`{a: 1}`), anchors and the like: no place, nothing to offer.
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

const MARKERS = /^( *)((?:-(?: +|$))*)/;

// A plain or quoted key, then a colon at the end or before a space.
const KEY =
  /^([^\s#'"[\]{},&*!|>%@`?][^#]*?|"[^"\\]*"|'[^']*')[ \t]*:(?=[ \t]|$)/;

const COMMENT = /(?:^|[ \t]+)#.*$/;

function unquote(value: string): string {
  return /^"[^"\\]*"$|^'[^']*'$/.test(value) ? value.slice(1, -1) : value;
}

/** One line, or undefined for a blank one or a comment. */
function readLine(line: string, start: number): YamlLine | undefined {
  const [markers, indentation, dashes] = MARKERS.exec(line)!;
  const rest = line.slice(markers.length);
  if (rest.startsWith("#") || (!rest.trim() && !dashes)) {
    return undefined;
  }

  const indent = indentation.length;
  const column = markers.length;
  const dash = dashes ? indent + dashes.lastIndexOf("-") : -1;

  const key = KEY.exec(rest);
  const keyEnd = key ? key[0].length : 0;
  const afterKey = rest.slice(keyEnd);
  const valueOffset = keyEnd + afterKey.length - afterKey.trimStart().length;
  const value = rest.slice(valueOffset).replace(COMMENT, "").trimEnd();
  const valueFrom = start + column + valueOffset;

  return {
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
  };
}

/**
 * Every line of the text, by its number from 0. Blank lines, comments and
 * the text of block scalars (`|` and `>`) are undefined: none of them is
 * structure.
 */
export function readLines(text: string): (YamlLine | undefined)[] {
  const lines: (YamlLine | undefined)[] = [];
  // The lines of a block scalar are deeper than this column.
  let blockColumn = -1;

  let start = 0;
  for (const line of text.split("\n")) {
    const read = readLine(line, start);
    start += line.length + 1;

    if (blockColumn >= 0 && (!read || read.indent > blockColumn)) {
      lines.push(undefined);
      continue;
    }
    blockColumn = -1;

    lines.push(read);
    if (read && /^[|>]/.test(read.value)) {
      // A key's text is deeper than its key, a list item's than its `-`.
      blockColumn = read.key !== undefined ? read.column : read.dash;
    }
  }

  return lines;
}

/** The key line that holds the list whose items start at column `dash`. */
function listHolder(
  lines: (YamlLine | undefined)[],
  index: number,
  dash: number,
): YamlLine | undefined {
  for (let at = index - 1; at >= 0; at--) {
    const line = lines[at];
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
    return holds ? line : undefined;
  }

  return undefined;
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
): YamlMapping | undefined {
  const mapping: YamlMapping = { entries: new Map(), item: false };
  const add = (line: YamlLine) => {
    if (line.key !== undefined && !mapping.entries.has(line.key)) {
      mapping.entries.set(line.key, line);
    }
  };

  const own = lines[index];
  if (own) {
    add(own);
  }

  // Up, to the first key of the mapping and what holds it. The first line
  // of a list item starts its mapping.
  if (dash >= 0) {
    mapping.item = true;
    mapping.parent = listHolder(lines, index, dash);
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

      if (line.column === column) {
        if (line.key === undefined) {
          return undefined;
        }
        add(line);
        if (line.dash >= 0) {
          mapping.item = true;
          mapping.parent = listHolder(lines, at, line.dash);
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
    add(line);
  }

  return mapping;
}

/** The mapping that holds the key of a mapping, if that is one. */
export function parentMapping(
  lines: (YamlLine | undefined)[],
  mapping: YamlMapping,
): YamlMapping | undefined {
  const parent = mapping.parent;
  if (!parent) {
    return undefined;
  }

  const index = lines.indexOf(parent);
  // The first key of a list item has the `-` of the item.
  return mappingAt(lines, index, parent.column, parent.dash);
}

/** The keys of the mappings around a mapping, the nearest first. */
export function ancestorKeys(
  lines: (YamlLine | undefined)[],
  mapping: YamlMapping,
): string[] {
  const keys: string[] = [];
  for (
    let current: YamlMapping | undefined = mapping;
    current?.parent && keys.length < 50;
    current = parentMapping(lines, current)
  ) {
    keys.push(current.parent.key!);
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

  // After the cursor: nothing, or a comment. A `#` right at the cursor is
  // one too, once what is completed brings a space along.
  const after = text.slice(position, lineEnd);
  const spaceAfter = after.startsWith("#");
  if (!spaceAfter && after.replace(COMMENT, "").trim()) {
    return undefined;
  }

  const lines = readLines(text);
  const index = text.slice(0, lineStart).split("\n").length - 1;
  const before = text.slice(lineStart, position);

  // A key being typed: only spaces, `- ` and a word before the cursor.
  const typingKey = /^( *)((?:- +)*)([\w-]*)$/.exec(before);
  if (typingKey) {
    const [, indentation, dashes, typed] = typingKey;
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
  const lines = readLines(text);
  const index = text.slice(0, position).split("\n").length - 1;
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
