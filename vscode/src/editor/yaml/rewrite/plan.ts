import {
  isAlias,
  isCollection,
  isMap,
  isPair,
  isScalar,
  parseDocument,
  visit,
  type Node,
  type YAMLMap,
  type YAMLSeq,
} from "yaml";
import { flowLines } from "./lines.ts";
import { blockText, foldedText, isProse, quotedText } from "./text.ts";

export type Form = "literal" | "folded" | "quoted" | "lines";
export type Rewrite = { form: Form; start: number; end: number; text: string };

type Target = {
  node: Node;
  // The end of the key it belongs to, up to and including the colon.
  keyEnd?: number;
  // The column its lines have to start at when they go below it.
  indent: number;
};

// Quoting something short only to put it on two lines helps nobody.
const longText = 40;

const read = (text: string) =>
  parseDocument(text, {
    stringKeys: true,
    schema: "failsafe",
    logLevel: "silent",
  });

// The same value, written in another way.
export function rewrites(text: string, from: number, to: number): Rewrite[] {
  const doc = read(text);
  if (doc.errors.length) return [];
  const target = targetAt(text, doc, from, to);
  if (!target) return [];

  const before = meaning(doc);
  return forms(text, target).filter(({ start, end, text: changed }) => {
    const after = read(text.slice(0, start) + changed + text.slice(end));
    return !after.errors.length && meaning(after) === before;
  });
}

// The value the selection is in. Its key counts too, because that is where
// the cursor usually is.
function targetAt(
  text: string,
  doc: ReturnType<typeof read>,
  from: number,
  to: number,
) {
  let found: Target | undefined;
  visit(doc, {
    Node(key, node, path) {
      if (key === "key" || !node.range || isAlias(node)) return;
      const flow = isCollection(node) && node.flow;
      if (isCollection(node) && !flow) return;

      const parent = path.at(-1);
      const name = isPair(parent) && isScalar(parent.key) ? parent.key : null;
      const start = name?.range?.[0] ?? node.range[0];
      const end = node.range[0] + written(text, node).trimEnd().length;
      if (from >= start && to <= end) {
        const colon = name?.range && text.indexOf(":", name.range[1]);
        found = {
          node,
          keyEnd: colon ? colon + 1 : undefined,
          indent: column(text, start) + (name ? 2 : 0),
        };
      }

      // What is inside goes along with the outer brackets.
      if (flow) return visit.SKIP;
    },
  });
  return found;
}

function forms(text: string, target: Target): Rewrite[] {
  const { node } = target;
  if (node.tag) return [];
  if (isCollection(node)) {
    const lines = flowLines(text, node);
    return lines ? [below(text, target, lines)] : [];
  }
  if (!isScalar(node) || typeof node.value !== "string") return [];

  const { value } = node;
  if (node.type === "BLOCK_LITERAL" || node.type === "BLOCK_FOLDED") {
    const quoted = quotedText(value);
    return quoted ? [onLine(text, node, quoted)] : [];
  }

  if (node.type === "PLAIN" && !isProse(value)) return [];
  const severalLines = value.trimEnd().includes("\n");
  if (!severalLines && value.length < longText && !/\{[{%]/.test(value))
    return [];
  const literal = blockText(value);
  if (!literal) return [];

  const folded = foldedText(value, target.indent);
  const found = [
    behind(text, target, "literal", "|", literal),
    behind(text, target, "folded", ">", folded),
  ];
  // Text that has lines keeps them best in |, and one long line reads best in >.
  return severalLines ? found : found.reverse();
}

// Put the lines of a collection below its key, or behind its dash.
function below(text: string, target: Target, lines: string[]): Rewrite {
  const { node, keyEnd, indent } = target;
  const [first, end] = node.range!;
  const margin = "\n" + " ".repeat(indent);
  if (keyEnd === undefined)
    return { form: "lines", start: first, end, text: lines.join(margin) };

  // An anchor stays behind the key.
  const start = keyEnd + text.slice(keyEnd, first).trimEnd().length;
  const { comment, end: last } = lineRest(text, end);
  return {
    form: "lines",
    start,
    end: last,
    text: comment + margin + lines.join(margin),
  };
}

// Put text in a block that starts behind its key or dash.
function behind(
  text: string,
  { node, keyEnd, indent }: Target,
  form: Form,
  sign: string,
  lines: string[],
): Rewrite {
  const value = String((node as { value?: unknown }).value);
  const [first, end] = node.range!;
  // The text may be on the line below its key, where a block looks odd.
  const attached = keyEnd !== undefined && !text.slice(keyEnd, first).trim();
  const { comment, end: last } = lineRest(text, end);

  const endsLine = value.endsWith("\n");
  const header = sign + (endsLine ? "" : "-") + comment;
  const margin = " ".repeat(indent);
  const body = lines.map((line) => line && margin + line);
  return {
    form,
    start: attached ? keyEnd : first,
    end: last,
    text:
      (attached ? " " : "") +
      [header, ...body].join("\n") +
      // The last line break is only part of the text when it is there.
      (endsLine && last === text.length ? "\n" : ""),
  };
}

// Put the text of a block behind its key again.
function onLine(text: string, node: Node, quoted: string): Rewrite {
  const [start] = node.range!;
  const source = written(text, node).trimEnd();
  const comment = /^[^\s#]+([ \t]+#[^\r\n]*)?/.exec(source)?.[1] ?? "";
  return {
    form: "quoted",
    start,
    end: start + source.length,
    text: quoted + comment,
  };
}

// A comment behind a value has to stay on the line of its key.
function lineRest(text: string, end: number) {
  const rest = /^[ \t]+#[^\r\n]*/.exec(text.slice(end))?.[0] ?? "";
  return { comment: rest, end: end + rest.length };
}

function written(text: string, { range }: Node) {
  return text.slice(range![0], range![1]);
}

function column(text: string, offset: number) {
  return offset - (text.lastIndexOf("\n", offset - 1) + 1);
}

// Everything Home Assistant reads, to compare before and after. Unquoted text
// like on or 5 is not the same as its quoted form.
function meaning(doc: ReturnType<typeof read>) {
  const nodes: unknown[] = [];
  visit(doc, {
    Node(key, node, path) {
      const { tag, anchor } = node as { tag?: string; anchor?: string };
      // Nothing at all is not always a node, depending on the way it is written.
      const empty = isScalar(node) && node.type === "PLAIN" && !node.source;
      if (empty && !tag && !anchor) return;
      nodes.push([path.length, key, tag, anchor]);
      if (isAlias(node)) nodes.push(node.source);
      else if (isScalar(node)) {
        const value = String(node.value ?? "");
        nodes.push(node.type === "PLAIN" && !isProse(value), value);
      } else nodes.push(isMap(node), (node as YAMLMap | YAMLSeq).items.length);
    },
  });
  return JSON.stringify(nodes);
}
