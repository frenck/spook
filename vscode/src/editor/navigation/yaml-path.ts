import { isMap, isNode, isScalar, isSeq, type Node } from "yaml";

import { t } from "../../i18n.ts";
import { sections } from "../configuration/sections.ts";
import { parseYaml } from "../yaml/parse.ts";

type Segment = string | number;
type Field = {
  segment: Segment;
  node: Node;
  tagStart?: number;
  key?: { start: number; end: number };
};

function root(text: string) {
  const doc = parseYaml(text, { keepSourceTokens: true });
  if (doc.errors.some((error) => error.code === "DUPLICATE_KEY"))
    throw new Error(
      t("Resolve duplicate YAML keys before navigating by path."),
    );
  if (doc.errors.length)
    throw new Error(t("Fix the YAML syntax before navigating by path."));
  return doc.contents;
}

// Only descend through actual source nodes. An alias has no children here.
function* fields(parent: Node): Generator<Field> {
  if (isMap(parent)) {
    for (const { key, value, srcToken } of parent.items) {
      if (
        !isScalar(key) ||
        key.tag ||
        !key.range ||
        typeof key.value !== "string"
      )
        continue;
      const [start, end] = key.range;
      yield {
        segment: key.value,
        tagStart: srcToken?.sep?.find((part) => part.type === "tag")?.offset,
        node: isNode(value) ? value : key,
        key: { start, end },
      };
    }
  } else if (isSeq(parent)) {
    const token = parent.srcToken;
    for (const [segment, node] of parent.items.entries()) {
      if (!isNode(node)) continue;
      const prefix =
        token?.type === "block-seq" || token?.type === "flow-collection"
          ? token.items[segment]?.start
          : undefined;
      const dash = prefix?.find((part) => part.type === "seq-item-ind");
      yield {
        segment,
        tagStart: prefix?.find((part) => part.type === "tag")?.offset,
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
    const field = findField(parent, ({ key, node, tagStart }) => {
      if (key && key.start <= offset && offset <= key.end) return true;
      if (!node.range) return false;
      const [start, end] = node.range;
      if (tagStart !== undefined && tagStart <= offset && offset <= start)
        return true;
      if (
        key &&
        offset > key.end &&
        offset <= start &&
        /^:?[ \t]*$/.test(text.slice(key.end, offset))
      )
        return true;
      if (offset < start || offset > end) return false;
      // End puts the cursor just after a scalar, alias or closing bracket.
      // Block collections can end at the start of the next sibling instead.
      return (
        offset < end ||
        offset === text.length ||
        !(isMap(node) || isSeq(node)) ||
        node.flow === true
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
    t(
      "Enter a YAML path such as data['actions'][0] or paste a validation error.",
    ),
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
        const key: unknown = JSON.parse(json);
        if (typeof key !== "string") throw invalid;
        parts.push(key);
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
  if (/\bdata\[/u.test(rest))
    throw new Error(t("Paste one YAML path at a time."));
  if (/^\s+\[/u.test(rest) || (rest && !/^(?:[.,:;]?(?:\s|$)|\))/u.test(rest)))
    throw invalid;
  return parts;
}

function locate(parent: Node | null, parts: Segment[]) {
  let field: Field | undefined;
  for (const part of parts) {
    if (!parent) return;
    field = findField(parent, ({ segment }) => segment === part);
    if (!field) return;
    parent = field.node;
  }
  if (!field?.node.range) return;
  const [start, end] = field.node.range;
  if (start === end) return field.key;
  return { start, end };
}

export function resolvePath(
  text: string,
  path: string,
  configuration?: { domain?: string; cursor: number },
) {
  const parts = segments(path);
  const document = root(text);
  const exact = locate(document, parts);
  if (exact) return exact;
  if (!configuration)
    throw new Error(t("This YAML path does not exist in the current draft."));

  // Home Assistant may validate a single automation or script. Restrict
  // relative paths to the section under the cursor, never a sibling.
  if (
    typeof parts[0] === "string" &&
    !(isMap(document) && document.has(parts[0]))
  ) {
    const { cursor, domain } = configuration;
    const section = sections(text, domain).find(
      ({ start, end }) => start <= cursor && cursor <= end,
    );
    if (section) {
      const match = locate(root(section.text), parts);
      if (match)
        return {
          start: section.start + match.start,
          end: section.start + match.end,
        };
    }
  }
  throw new Error(
    t(
      "Could not find that path in this file or the current automation or script.",
    ),
  );
}

// Validation can report many paths for one draft. Parse once and remember
// the fields of each visited mapping or sequence. Missing required fields
// belong on the nearest existing parent, never on a neighbouring value.
export function validationLocations(text: string) {
  const document = root(text);
  const index = new WeakMap<Node, Map<Segment, Field>>();
  const first = document?.range?.[0] ?? 0;
  return (path: Segment[]) => {
    let parent: Node | null = document;
    let key: { start: number; end: number } | undefined;
    let exact = true;
    for (const segment of path) {
      if (!parent) {
        exact = false;
        break;
      }
      let children = index.get(parent);
      if (!children) {
        children = new Map(
          [...fields(parent)].map((field) => [field.segment, field]),
        );
        index.set(parent, children);
      }
      const field = children.get(segment);
      if (!field) {
        exact = false;
        break;
      }
      key = field.key;
      parent = field.node;
    }
    const range = parent?.range;
    const value =
      range && isScalar(parent) && range[0] !== range[1]
        ? { start: range[0], end: range[1] }
        : undefined;
    const fallback = range?.[0] ?? first;
    return {
      exact,
      key,
      value,
      span: (exact && value) ||
        key || { start: fallback, end: Math.min(text.length, fallback + 1) },
    };
  };
}
