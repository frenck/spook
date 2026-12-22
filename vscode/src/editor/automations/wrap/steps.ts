import { isMap, parseDocument } from "yaml";
import { actionSteps } from "../../completion/action-position.ts";
import type { DocumentKind } from "../../drafts/draft.ts";
import { selectedRows, type Rows } from "../../yaml/selected-rows.ts";

export type Steps = Rows;

// The steps a selection touches.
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

  return selectedRows(text, root, new Set(actionSteps(root)), from, to);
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
