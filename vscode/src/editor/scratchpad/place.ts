import {
  isAlias,
  isCollection,
  isMap,
  isPair,
  isScalar,
  isSeq,
  parseDocument,
  visit,
  type Node,
  type ParsedNode,
} from "yaml";
import { decodedTemplate } from "../templates/decoded.ts";
import { blockText, foldedText } from "../yaml/rewrite/text.ts";

type Path = readonly (string | number)[];

// One text in YAML, and where it is written.
export type Place = {
  start: number;
  end: number;
  // As it is written, with its quotes and indentation.
  raw: string;
  // As a template reads it.
  value: string;
  path: Path;
};

type Written = {
  type?: string;
  // Blocks do not fit between brackets.
  flow: boolean;
  // Where the lines of a new block start.
  indent: number;
};

type Found = Place & Written;

const read = (text: string) =>
  parseDocument(text, { logLevel: "silent", prettyErrors: false });

const column = (text: string, offset: number) =>
  offset - (text.lastIndexOf("\n", offset - 1) + 1);

function pathOf(ancestors: readonly unknown[], node: unknown) {
  const path: (string | number)[] = [];
  ancestors.forEach((ancestor, index) => {
    const next = ancestors[index + 1] ?? node;
    if (isPair(ancestor)) path.push(String(ancestor.key));
    else if (isSeq(ancestor))
      path.push(nameOf(next) ?? ancestor.items.indexOf(next));
  });
  return path;
}

// An item with a name of its own is still that one after a list changed.
function nameOf(item: unknown) {
  if (!isMap(item)) return;
  for (const key of ["id", "unique_id", "alias"]) {
    const name = item.get(key);
    if (typeof name === "string" && name) return key + " " + name;
  }
}

const samePath = (a: Path, b: Path) =>
  a.length === b.length && a.every((part, index) => part === b[index]);

// Every text with a value of its own. Nothing when the YAML has a mistake.
function texts(text: string): Found[] | undefined {
  const doc = read(text);
  if (doc.errors.length) return;

  const found: Found[] = [];
  visit(doc, {
    Scalar(key, node, ancestors) {
      if (
        key === "key" ||
        node.tag ||
        !node.range ||
        typeof node.value !== "string"
      )
        return;
      const [start, end] = node.range;
      const parent = ancestors.at(-1);
      const name =
        isPair(parent) && isScalar(parent.key) ? parent.key.range?.[0] : null;
      found.push({
        start,
        end,
        raw: text.slice(start, end),
        value: node.value,
        path: pathOf(ancestors, node),
        type: node.type,
        flow: ancestors.some((one) => isCollection(one) && one.flow),
        indent: column(text, name ?? start) + (name == null ? 0 : 2),
      });
    },
  });
  return found;
}

// The template around the cursor.
export function placeAt(text: string, offset: number): Place | undefined {
  const scalar = decodedTemplate(text, offset);
  const found =
    scalar && texts(text)?.find(({ start }) => start === scalar.start);
  if (!scalar || !found) return;
  const { start, end, raw, path } = found;
  return { start, end, raw, path, value: scalar.value };
}

// Whether the cursor is on something that a blueprint fills in.
export function onInput(text: string, offset: number) {
  let on = false;
  visit(read(text), {
    Node(key, node) {
      if (key === "key" || !node.range) return;
      const { tag } = node as { tag?: string };
      const tagged = tag === "!input" ? tag.length + 1 : 0;
      if (tagged && node.range[0] - tagged <= offset && offset <= node.range[1])
        on = true;
    },
  });
  return on;
}

export type Look =
  | { place: Place }
  | { changed: Place }
  // There is a mistake in the YAML, so nobody can tell.
  | { unreadable: true }
  | { gone: true };

// Where a template is now. Its position moves along with what is typed around
// it. When that is not where it is, look at the way to it and at the text.
export function lookFor(text: string, from: Place): Look {
  const found = texts(text);
  if (!found) return { unreadable: true };

  const written = found.filter(({ raw }) => raw === from.raw);
  const place =
    written.find(({ start }) => start === from.start) ??
    written.find(({ path }) => samePath(path, from.path)) ??
    (written.length === 1 ? written[0] : undefined);
  if (place) return { place: { ...place, value: from.value } };

  const there =
    found.find(({ path }) => samePath(path, from.path)) ??
    found.find(({ start }) => start === from.start);
  if (!there) return { gone: true };
  // The same template in other quotes is still the same template.
  const value = decodedTemplate(text, there.start)?.value ?? there.value;
  return value === from.value
    ? { place: { ...there, value } }
    : { changed: { ...there, value } };
}

type Edit = { start: number; end: number; text: string };

// Write a template where another one is, in the way that one is written when
// that can hold it. Every try is read again, so what ends up in the YAML is
// exactly this template, and nothing around it changes.
export function writeAt(
  text: string,
  place: Place,
  template: string,
): Edit | undefined {
  const before = texts(text);
  const at = before?.findIndex(({ start }) => start === place.start) ?? -1;
  if (!before || at < 0) return;

  const windows = text.includes("\r\n");
  const value = template.replaceAll("\r\n", "\n");
  for (const written of forms(text, before[at], value)) {
    const edit = {
      ...written,
      text: windows ? written.text.replaceAll("\n", "\r\n") : written.text,
    };
    const result = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
    const after = texts(result);
    if (
      after?.length === before.length &&
      after.every((one, index) =>
        index === at
          ? valueAt(result, one) === value && samePath(one.path, place.path)
          : one.value === before[index].value &&
            samePath(one.path, before[index].path),
      ) &&
      sameAround(text, result)
    )
      return edit;
  }
}

function valueAt(text: string, { start, value }: Found) {
  return decodedTemplate(text, start)?.value ?? value;
}

// Numbers, tags and aliases are not in the list of texts.
function sameAround(before: string, after: string) {
  const [a, b] = [before, after].map((text) => {
    const rest: unknown[] = [];
    visit(read(text), {
      Node(_, node) {
        if (isScalar(node) && typeof node.value === "string" && !node.tag)
          return;
        const { tag, anchor } = node as Node & ParsedNode;
        rest.push(
          tag,
          anchor,
          isAlias(node)
            ? node.source
            : isScalar(node)
              ? String(node.value)
              : isMap(node),
        );
      },
    });
    return JSON.stringify(rest);
  });
  return a === b;
}

function* forms(text: string, found: Found, value: string): Generator<Edit> {
  const { start, end, raw, type, flow, indent } = found;
  const block = type === "BLOCK_LITERAL" || type === "BLOCK_FOLDED";
  const line = !value.includes("\n");
  const quoted = JSON.stringify(value);
  const empty = !value.trim();

  if (block) {
    // A block keeps its own indentation and the comment behind its sign.
    const body = /\n([ \t]*)[^\s]/.exec(raw.replaceAll("\r\n", "\n"))?.[1];
    const margin = body ?? " ".repeat(indent);
    const comment = /^[|>][^\s#]*([ \t]+#[^\r\n]*)/.exec(raw)?.[1] ?? "";
    // The last line break of a block is part of it, but the one in front of
    // what comes next has to stay.
    const closed = raw.endsWith("\n");
    if (type === "BLOCK_FOLDED" && !empty) {
      const lines = foldedLines(raw, value, margin.length);
      yield* blocks(start, end, ">", comment, margin, lines, value, closed);
    }
    if (!empty) {
      const lines = value.replace(/\n+$/, "").split("\n");
      yield* blocks(start, end, "|", comment, margin, lines, value, closed);
    }
    yield {
      start,
      end,
      text: quoted + comment + (closed ? "\n" : ""),
    };
    return;
  }

  if (line) {
    if (type === "PLAIN") yield { start, end, text: value };
    if (type === "QUOTE_SINGLE" || (type === "PLAIN" && value.includes('"')))
      yield { start, end, text: "'" + value.replaceAll("'", "''") + "'" };
  } else if (!flow && blockText(value)) {
    // A comment behind the quotes goes along to the line of the sign.
    const comment = /^[ \t]+#[^\r\n]*/.exec(text.slice(end))?.[0] ?? "";
    const last = end + comment.length;
    const lines = value.replace(/\n+$/, "").split("\n");
    const margin = " ".repeat(indent);
    yield* blocks(start, last, "|", comment, margin, lines, value, false);
    // At the very end of a file nothing comes behind it.
    if (last === text.length)
      yield* blocks(start, last, "|", comment, margin, lines, value, true);
  }
  yield { start, end, text: quoted };
}

function* blocks(
  start: number,
  end: number,
  sign: string,
  comment: string,
  margin: string,
  lines: string[],
  value: string,
  closed: boolean,
): Generator<Edit> {
  const breaks = value.length - value.replace(/\n+$/, "").length;
  const keep = breaks === 0 ? "-" : breaks === 1 ? "" : "+";
  const body = [
    ...lines.map((line) => (line ? margin + line : "")),
    ...Array<string>(Math.max(0, breaks - 1)).fill(""),
  ];
  // A template that starts with spaces has to say how much of them is
  // indentation. That number depends on what is around it, so try them.
  const digits = /^\n*[ \t]/.test(value)
    ? Array.from({ length: 9 }, (_, index) => String(index + 1))
    : [""];
  for (const digit of digits)
    yield {
      start,
      end,
      text:
        [sign + digit + keep + comment, ...body].join("\n") +
        (closed ? "\n" : ""),
    };
}

const indented = (line: string) => /^[ \t]/.test(line);

// The lines of a > block. A line break there reads as a space, except around
// lines with more indentation. What was already there keeps its own breaks, so
// a small change stays a small change.
function foldedLines(raw: string, value: string, margin: number) {
  const known = new Map<string, string[]>();
  const old = raw
    .replaceAll("\r\n", "\n")
    .split("\n")
    .slice(1)
    .map((line) => line.slice(margin));
  let group: string[] = [];
  for (const line of [...old, ""]) {
    if (line && !indented(line)) {
      group.push(line);
      continue;
    }
    if (group.length) known.set(group.join(" "), group);
    group = [];
  }

  const result: string[] = [];
  let previous: string | undefined;
  let empty = 0;
  for (const line of value.replace(/\n+$/, "").split("\n")) {
    if (!line) {
      empty++;
      continue;
    }
    const kept =
      previous === undefined || indented(previous) || indented(line)
        ? empty
        : empty + 1;
    result.push(...Array<string>(kept).fill(""));
    result.push(
      ...(indented(line)
        ? [line]
        : (known.get(line) ?? foldedText(line, margin))),
    );
    previous = line;
    empty = 0;
  }
  return result;
}
