import type { DocumentKind } from "../../drafts/draft.ts";
import { type Rows, selectedRows } from "../../yaml/selected-rows.ts";
import { actionSteps } from "../automation-rows.ts";
import { flowIn } from "../flow-root.ts";

export type Steps = Rows;

// The steps a selection touches.
export function selectedSteps(
  text: string,
  kind: DocumentKind | undefined,
  from: number,
  to: number,
): Steps | undefined {
  const root = flowIn(text, kind);
  if (!root) return;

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
