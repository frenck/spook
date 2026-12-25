import {
  isAlias,
  isMap,
  isPair,
  isScalar,
  isSeq,
  type Node,
  parseDocument,
  visit,
} from "yaml";

import { referenceTags } from "../configuration/tags.ts";

type Mode = "draft" | "configuration" | "fragment";

type Block = {
  start: number;
  end: number;
  indent: number;
  header: string;
  body: string;
};

function read(text: string, mode: Mode) {
  const configuration = mode !== "draft";
  const doc = parseDocument(text, {
    stringKeys: true,
    keepSourceTokens: true,
    schema: configuration ? "failsafe" : "core",
    customTags: configuration ? referenceTags : undefined,
    logLevel: "error",
  });
  if (doc.errors.length || doc.warnings.length) return;
  // An included file can itself forward a reference. Validate the tag
  // and exact scalar spelling below without resolving the reference.
  if (
    !isMap(doc.contents) &&
    !(configuration && isSeq(doc.contents)) &&
    !(mode === "fragment" && isScalar(doc.contents) && doc.contents.tag)
  )
    return;

  const blocks: Block[] = [];
  const scalars: unknown[] = [];
  const anchors = new Map<string, Node>();
  const structure: unknown[] = [];
  const comments = [doc.commentBefore, doc.comment];
  let safe = true;
  visit(doc, {
    Node(key, node, path) {
      // Record the ordered syntax tree instead of expanding aliases through
      // toJS. Depth and child position tie each anchor and comment to its node.
      if (configuration)
        structure.push([
          path.length,
          key,
          node.anchor,
          node.commentBefore,
          node.comment,
          isAlias(node)
            ? ["alias", node.source]
            : isScalar(node)
              ? ["scalar", node.value]
              : [isMap(node) ? "map" : "sequence", node.items.length],
        ]);
      if (isAlias(node)) {
        const target = anchors.get(node.source);
        if (!configuration || !target || path.includes(target)) {
          safe = false;
          return visit.BREAK;
        }
        return;
      }
      if (node.anchor) {
        if (
          !configuration ||
          key === "key" ||
          !/^[a-zA-Z0-9_-]+$/.test(node.anchor) ||
          anchors.has(node.anchor)
        ) {
          safe = false;
          return visit.BREAK;
        }
        anchors.set(node.anchor, node);
      }
      if (
        configuration &&
        key === "key" &&
        isScalar(node) &&
        node.value === "<<" &&
        node.type === "PLAIN"
      ) {
        // Only accept explicit merges of previously anchored mappings.
        const pair = path.at(-1);
        const value = isPair(pair) ? pair.value : undefined;
        const sources = isSeq(value) ? value.items : [value];
        if (
          !sources.length ||
          sources.some(
            (source) => !isAlias(source) || !isMap(anchors.get(source.source)),
          )
        ) {
          safe = false;
          return visit.BREAK;
        }
      }
      if (
        node.tag &&
        (!configuration ||
          key === "key" ||
          !isScalar(node) ||
          !referenceTags.some(({ tag }) => tag === node.tag) ||
          typeof node.value !== "string" ||
          !node.value.trim() ||
          node.srcToken?.type === "block-scalar")
      ) {
        safe = false;
        return visit.BREAK;
      }
      if (!configuration) {
        if (node.commentBefore) comments.push(node.commentBefore);
        if (node.comment) comments.push(node.comment);
      }
      if (!isScalar(node)) return;
      // Keep the exact spelling as well as the decoded value. Home Assistant
      // can interpret plain scalars differently from this YAML parser.
      if (configuration && node.range && node.srcToken?.type !== "block-scalar")
        scalars.push(node.tag, text.slice(node.range[0], node.range[1]));
      // Parsed numbers may already be rounded. Refuse to rewrite their spelling.
      scalars.push(
        node.type,
        typeof node.value === "number" ? node.source : null,
      );
      const n = node.value;
      if (
        typeof n === "number" &&
        (!Number.isFinite(n) ||
          (Number.isInteger(n) && !Number.isSafeInteger(n)))
      )
        safe = false;
      if (node.srcToken?.type === "block-scalar" && node.range) {
        const [start, end] = node.range;
        const { source: body, indent } = node.srcToken;
        blocks.push({
          start,
          end,
          indent,
          body,
          header: text.slice(start, end - body.length),
        });
      }
    },
  });
  if (!safe) return;
  return {
    doc,
    blocks,
    signature: JSON.stringify([
      configuration ? structure : doc.toJS(),
      comments,
      scalars,
    ]),
  };
}

// YAML folds line breaks in > scalars before printing. Keep the author's
// template layout and change only the indentation of the original lines.
function restoreBlocks(
  text: string,
  blocks: Block[],
  printed: Summary | undefined,
) {
  if (!printed || printed.blocks.length !== blocks.length) return;
  let result = "";
  let offset = 0;
  for (const [index, block] of blocks.entries()) {
    const target = printed.blocks[index];
    const { header, body } = block;
    const first = /^ *(?=[^ \n])/m.exec(body);
    const explicit = /[1-9]/.exec(header.split("#")[0]);
    const indent = explicit
      ? block.indent + Number(explicit[0])
      : (first?.[0].length ?? 0);
    const prefix = " ".repeat(
      target.indent + (explicit ? Number(explicit[0]) : 2),
    );
    result += text.slice(offset, target.start) + header;
    result += body.replace(/^ +/gm, (space) =>
      space.length < indent ? "" : prefix + space.slice(indent),
    );
    offset = target.end;
  }
  return result + text.slice(offset);
}

export function formatYaml(text: string) {
  return formatDocument(text, "draft");
}

export function formatConfiguration(text: string, fragment = false) {
  return formatDocument(text, fragment ? "fragment" : "configuration");
}

type Summary = { signature: string; blocks: Block[] };

function formatDocument(
  text: string,
  mode: Mode,
  selection?: { start: number; end: number },
): string | undefined {
  try {
    const normalized = text.replaceAll("\r\n", "\n");
    const source = read(normalized, mode);
    if (!source) return;
    // Printing, restoring blocks and applying a selection often produce
    // identical YAML. Validate each distinct string once within this edit.
    const summaries = new Map<string, Summary>([[normalized, source]]);
    function inspect(value: string) {
      const known = summaries.get(value);
      if (known) return known;
      const parsed = read(value, mode);
      if (!parsed) return;
      const { signature, blocks } = parsed;
      const summary = { signature, blocks };
      summaries.set(value, summary);
      return summary;
    }
    const printed = source.doc.toString({ indent: 2, lineWidth: 0 });
    const output = source.blocks.length
      ? restoreBlocks(printed, source.blocks, inspect(printed))
      : printed;
    if (!output || source.signature !== inspect(output)?.signature) return;
    const formatted = text.includes("\r\n")
      ? output.replaceAll("\n", "\r\n")
      : output;
    if (!selection || formatted === text) return formatted;
    const partial = formatLines(
      text,
      formatted,
      selection.start,
      selection.end,
    );
    if (partial === text) return text;
    const original = inspect(text);
    if (original && original.signature === inspect(partial)?.signature)
      return partial;
  } catch {
    // An incomplete draft may not be representable by the YAML emitter.
    return undefined;
  }
}

export function formatRange(text: string, start: number, end: number) {
  return formatDocument(text, "draft", { start, end }) ?? text;
}

export function formatConfigurationRange(
  text: string,
  start: number,
  end: number,
  fragment = false,
) {
  return formatDocument(text, fragment ? "fragment" : "configuration", {
    start,
    end,
  });
}

// Keep the surrounding document as the authority on indentation. Only take
// complete lines from the formatted copy if the whole document still agrees.
function formatLines(
  text: string,
  formatted: string,
  start: number,
  end: number,
) {
  if (start >= end) return text;
  const before = text.split("\n");
  const after = formatted.split("\n");
  if (after.at(-1) === "" && before.at(-1) !== "") after.pop();
  if (before.length !== after.length) return text;
  let offset = 0;
  const output = before
    .map((line, index) => {
      const from = offset;
      offset += line.length + 1;
      const complete =
        from >= start && from + line.replace(/\r$/, "").length <= end;
      return complete ? after[index] : line;
    })
    .join("\n");
  return output;
}
