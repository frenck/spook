import { isAlias, isMap, isScalar, isSeq, parseDocument, visit } from "yaml";
import { referenceTags } from "../tags.ts";

type Span = { start: number; end: number };
export type Shape = Span & {
  kind: "mapping" | "list" | "scalar" | "empty" | "unknown" | "include";
  keys?: (Span & { name: string })[];
  count?: number;
  syntax?: (Span & { message: string })[];
};

const dynamic = /\{[{%#]|\[\[\[/;

function simple(node: unknown, text: string) {
  if (
    !isScalar(node) ||
    !node.range ||
    typeof node.value !== "string" ||
    !node.value.trim() ||
    /[\p{Cc}\p{Cf}]/u.test(node.value) ||
    dynamic.test(node.value) ||
    node.type === "BLOCK_LITERAL" ||
    node.type === "BLOCK_FOLDED"
  )
    return;
  const [start, end] = node.range;
  if (/[\r\n]/.test(text.slice(start, end))) return;
  return { name: node.value, start, end };
}

const syntaxMessages: Record<string, string> = {
  DUPLICATE_KEY: "This YAML key appears more than once in the same mapping.",
  BAD_INDENT: "Check YAML indentation and closing brackets or braces.",
  TAB_AS_INDENT: "Use spaces instead of tabs for YAML indentation.",
  MISSING_CHAR: "Check for a missing colon, quote or closing delimiter.",
  BAD_DQ_ESCAPE: "Invalid escape in a double-quoted YAML string.",
  MULTIPLE_DOCS: "Use a single YAML document in this file.",
  UNEXPECTED_TOKEN: "Unexpected YAML token. Check the surrounding syntax.",
};

// Only report failures confirmed by the editor's string-key parser. YAML
// 1.1 may treat distinct keys such as yes and true as the same boolean.
function syntaxProblems(text: string) {
  const { errors } = parseDocument(text, {
    stringKeys: true,
    logLevel: "error",
    prettyErrors: false,
  });
  return errors.slice(0, 10).map(({ code, pos }) => {
    // At EOF the parser can point one character past the document.
    const start = Math.max(0, Math.min(pos[0], text.length - 1));
    const end = Math.min(text.length, Math.max(start + 1, pos[1]));
    return {
      start,
      end,
      message: syntaxMessages[code] ?? "Check the YAML syntax here.",
    };
  });
}

// Never resolve references or keep the document, raw errors or scalar values.
// The directory merge tags take only actual mappings or lists, respectively.
export function shape(text: string): Shape {
  const unknown: Shape = { kind: "unknown", start: 0, end: 0 };
  const doc = parseDocument(text, {
    schema: "yaml-1.1",
    // PyYAML resolves yes/no as booleans but keeps single-letter y/n keys.
    customTags: (tags) => [
      {
        tag: "tag:yaml.org,2002:str",
        default: true,
        test: /^[yn]$/i,
        resolve: (value: string) => value,
      },
      ...tags,
      ...referenceTags,
    ],
    resolveKnownTags: false,
    logLevel: "error",
    prettyErrors: false,
  });
  if (doc.errors.length) {
    const syntax = syntaxProblems(text);
    if (syntax.length) unknown.syntax = syntax;
    return unknown;
  }
  if (doc.warnings.length) return unknown;
  const root = doc.contents;
  if (!root) return { kind: "empty", start: 0, end: 0 };
  if (!root.range || root.anchor || isAlias(root)) return unknown;
  const [start, end] = root.range;
  if (root.tag) {
    if (root.tag === "!include" && simple(root, text))
      return { kind: "include", start, end };
    return unknown;
  }
  if (isScalar(root)) {
    if (root.value === null) return { kind: "empty", start, end };
    if (typeof root.value === "string" && dynamic.test(root.value))
      return unknown;
    const block = root.type === "BLOCK_LITERAL" || root.type === "BLOCK_FOLDED";
    return { kind: "scalar", start, end: block ? start + 1 : end };
  }

  let ambiguous = false;
  visit(doc, {
    Node(key, node) {
      if (
        isAlias(node) ||
        node.anchor ||
        (key === "key" &&
          (!isScalar(node) ||
            node.tag ||
            node.source === "<<" ||
            (typeof node.value === "string" && dynamic.test(node.value)))) ||
        (node.tag &&
          (!referenceTags.some(({ tag }) => tag === node.tag) ||
            !simple(node, text)))
      ) {
        ambiguous = true;
        return visit.BREAK;
      }
    },
  });
  if (ambiguous) return unknown;
  if (isSeq(root))
    return { kind: "list", start, end: start + 1, count: root.items.length };
  if (!isMap(root)) return unknown;
  const keys: NonNullable<Shape["keys"]> = [];
  for (const { key } of root.items) {
    const item = simple(key, text);
    if (!item) return unknown;
    keys.push(item);
  }
  return {
    kind: "mapping",
    start: keys[0]?.start ?? start,
    end: keys[0]?.end ?? start + 1,
    count: keys.length,
    keys,
  };
}
