import { isMap, isNode, isScalar, isSeq, parseDocument, type Node } from "yaml";

type Segment = string | number;
type Field = {
  segment: Segment;
  node: Node;
  key?: { start: number; end: number };
};

function root(text: string) {
  const doc = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    keepSourceTokens: true,
  });
  if (doc.errors.some((error) => error.code === "DUPLICATE_KEY"))
    throw new Error("Resolve duplicate YAML keys before navigating by path.");
  if (doc.errors.length)
    throw new Error("Fix the YAML syntax before navigating by path.");
  return doc.contents;
}

// Only descend through actual source nodes. An alias has no children here.
function* fields(parent: Node): Generator<Field> {
  if (isMap(parent)) {
    for (const { key, value } of parent.items) {
      if (!isScalar(key) || !key.range || typeof key.value !== "string")
        continue;
      const [start, end] = key.range;
      yield {
        segment: key.value,
        node: isNode(value) ? value : key,
        key: { start, end },
      };
    }
  } else if (isSeq(parent)) {
    const token = parent.srcToken;
    for (const [segment, node] of parent.items.entries()) {
      if (!isNode(node)) continue;
      const dash =
        token?.type === "block-seq"
          ? token.items[segment]?.start.find(
              (part) => part.type === "seq-item-ind",
            )
          : undefined;
      yield {
        segment,
        node,
        key: dash && { start: dash.offset, end: dash.offset + 1 },
      };
    }
  }
}

function findField(parent: Node, matches: (field: Field) => boolean) {
  for (const field of fields(parent)) if (matches(field)) return field;
}

function bracket(part: Segment) {
  if (typeof part === "number") return `[${part}]`;
  const escaped = JSON.stringify(part).slice(1, -1).replaceAll("'", "\\'");
  return `['${escaped}']`;
}

export function pathAt(text: string, offset: number): string | undefined {
  let parent: Node | null = root(text);
  let path = "data";
  while (parent) {
    const field = findField(parent, ({ key, node }) => {
      if (key && key.start <= offset && offset <= key.end) return true;
      if (!node.range) return false;
      const [start, end] = node.range;
      if (
        key &&
        offset > key.end &&
        offset <= start &&
        /^:?[ \t]*$/.test(text.slice(key.end, offset))
      )
        return true;
      return (
        start <= offset &&
        (offset < end ||
          (offset === end && (isScalar(node) || offset === text.length)))
      );
    });
    if (!field) break;
    path += bracket(field.segment);
    parent = field.node;
  }
  return path === "data" ? undefined : path;
}

function segments(input: string): Segment[] {
  const start = /(?:^|[\s@:(])data(?=\[)/u.exec(input);
  const invalid = new Error(
    "Enter a YAML path such as data['actions'][0] or paste a validation error.",
  );
  if (!start) throw invalid;
  const parts: Segment[] = [];
  let offset = start.index + start[0].length;
  const segment = /\[(0|[1-9]\d*|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")\]/uy;
  while (input[offset] === "[") {
    segment.lastIndex = offset;
    const match = segment.exec(input);
    if (!match) throw invalid;
    const value = match[1];
    if (value.startsWith("'") || value.startsWith('"')) {
      // Normalize single-quoted Python-style keys to JSON string literals.
      const json = value.startsWith("'")
        ? '"' +
          value
            .slice(1, -1)
            .replace(/\\.|"/gu, (s) =>
              s === "\\'" ? "'" : s === '"' ? '\\"' : s,
            ) +
          '"'
        : value;
      try {
        parts.push(JSON.parse(json));
      } catch {
        throw invalid;
      }
    } else {
      const index = Number(value);
      if (!Number.isSafeInteger(index)) throw invalid;
      parts.push(index);
    }
    offset = segment.lastIndex;
  }
  const rest = input.slice(offset);
  if (/\bdata\[/u.test(rest)) throw new Error("Paste one YAML path at a time.");
  if (/^\s+\[/u.test(rest) || (rest && !/^(?:[.,:;]?(?:\s|$)|\))/u.test(rest)))
    throw invalid;
  return parts;
}

export function resolvePath(text: string, path: string) {
  let parent: Node | null = root(text);
  let field: Field | undefined;
  for (const part of segments(path)) {
    field = parent
      ? findField(parent, ({ segment }) => segment === part)
      : undefined;
    if (!field)
      throw new Error("This YAML path does not exist in the current draft.");
    parent = field.node;
  }
  if (!field?.node.range) return;
  const [start, end] = field.node.range;
  if (start === end) return field.key;
  return { start, end };
}
