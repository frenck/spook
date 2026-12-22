import { isMap, isSeq, parseDocument, visit, type YAMLMap } from "yaml";
import { actionSteps } from "../../completion/action-position.ts";
import type { DocumentKind } from "../../drafts/draft.ts";

export type Steps = {
  root: YAMLMap;
  rows: YAMLMap[];
  // Whole lines, from the dash of the first step to the end of the last one.
  start: number;
  end: number;
  indent: number;
  lines: string[];
};

// The steps a selection touches. When it covers more than one level, take the
// steps on the level that holds all of it.
export function selectedSteps(
  text: string,
  kind: DocumentKind | undefined,
  from: number,
  to: number,
): Steps | undefined {
  if (kind !== "automation" && kind !== "script") return;
  const doc = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    logLevel: "error",
  });
  const root = doc.contents;
  if (doc.errors.length || !isMap(root)) return;
  if (root.has("use_blueprint") || root.has("sequence") !== (kind === "script"))
    return;

  const known = new Set(actionSteps(root));
  let found: Steps | undefined;
  visit(root, {
    Collection(_, node) {
      if (node.flow || node.tag || node.anchor) return visit.SKIP;
      if (!isSeq(node)) return;

      const items = node.items.map((item) => {
        if (!isMap(item) || !known.has(item) || !item.range) return;
        const start = text.lastIndexOf("\n", item.range[0] - 1) + 1;
        if (!/^ *- +$/.test(text.slice(start, item.range[0]))) return;
        const last = item.range[0] + content(text, item);
        const newline = text.indexOf("\n", last);
        return { row: item, start, end: newline < 0 ? text.length : newline };
      });
      const touched = items.flatMap((item) =>
        item && item.start <= to && item.end >= from ? [item] : [],
      );
      if (!touched.length) return;
      const [{ start }] = touched;
      const { end } = touched.at(-1)!;
      if (from < start || to > end) return;

      const lines = text.slice(start, end).split(/\r?\n/);
      found = {
        root,
        rows: touched.map(({ row }) => row),
        start,
        end: text[end - 1] === "\r" ? end - 1 : end,
        indent: lines[0].indexOf("-"),
        lines: lines.map((line) => line.replace(/\r$/, "")),
      };
    },
  });
  return found;
}

function content(text: string, { range }: YAMLMap) {
  return text.slice(range![0], range![1]).trimEnd().length;
}

export type Block = "if" | "choose" | "parallel";

// What goes above the steps, and how much deeper they move. The condition of a
// block is still to be filled in, right after "condition".
const blocks = {
  if: { above: ["- if:", "    - "], below: ["  then:"], depth: 4 },
  choose: {
    above: ["- choose:", "    - conditions:", "        - "],
    below: ["      sequence:"],
    depth: 8,
  },
  parallel: { above: ["- parallel:"], below: [], depth: 4 },
} as const;

// The steps inside a block, split where the cursor goes when there is one.
export function wrapSteps({ indent, lines }: Steps, block: Block) {
  const { above, below, depth } = blocks[block];
  const lead = " ".repeat(indent);
  const inner = lines.map((line) => line && " ".repeat(depth) + line);
  const head = above.map((line) => lead + line).join("\n");
  const tail = ["", ...below.map((line) => lead + line), ...inner].join("\n");
  return { head, tail, condition: block !== "parallel" };
}
