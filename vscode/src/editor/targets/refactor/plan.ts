import {
  isAlias,
  isMap,
  isPair,
  isScalar,
  isSeq,
  LineCounter,
  visit,
} from "yaml";

import { placeholders } from "../../configuration/tags.ts";
import { parseYaml } from "../../yaml/parse.ts";
import type { Edit } from "../../yaml/spans.ts";
import { type TargetReference, targetsInTree } from "../target-references.ts";
import {
  linkedTargets,
  repairEdits,
  type TargetDocument,
} from "../target-repairs.ts";

export type Input = { text: string; kind: TargetDocument };
export type Change = Edit & { line: number };

// An empty plan means no references. An unsafe file must be reported separately.
export function planChanges(
  { text, kind }: Input,
  ref: TargetReference,
  replacement: string,
): Change[] | undefined {
  const lineCounter = new LineCounter();
  const doc = parseYaml(text, {
    customTags: typeof kind === "string" ? undefined : placeholders,
    lineCounter,
  });
  if (doc.errors.length || doc.warnings.length) return;
  const refs =
    typeof kind === "string"
      ? targetsInTree(text, kind, doc)
      : linkedTargets(text, kind);
  if (!refs) return;
  const matches = refs.filter(
    ({ id, kind }) => id === ref.id && kind === ref.kind,
  );
  const starts = new Set(matches.map(({ start }) => start));
  let unsafe = false;
  visit(doc, {
    Node(key, node, path) {
      // An anchor on a parent can change unrelated uses of the same block.
      if (
        isAlias(node) ||
        node.anchor ||
        (node.tag && !placeholders.some(({ tag }) => tag === node.tag)) ||
        (key === "key" && isScalar(node) && node.value === "<<")
      ) {
        unsafe = true;
        return visit.BREAK;
      }
      if (!isSeq(node)) return;
      const parent = path.at(-1);
      const rows =
        kind === "dashboard" &&
        isPair(parent) &&
        isScalar(parent.key) &&
        ["entities", "badges"].includes(String(parent.key.value));
      let changed = 0;
      let existing = false;
      for (const item of node.items) {
        const value = rows && isMap(item) ? item.get("entity", true) : item;
        if (!isScalar(value) || !value.range) continue;
        const start = value.range[0];
        if (value.value === replacement) existing = true;
        if (
          value.value === ref.id &&
          (starts.has(start) || starts.has(start + 1))
        )
          changed++;
      }
      if (changed > 1 || (changed && existing)) {
        unsafe = true;
        return visit.BREAK;
      }
    },
  });
  if (unsafe) return;
  if (!matches.length) return [];
  try {
    return repairEdits(text, kind, matches, replacement, refs).map((edit) => ({
      ...edit,
      line: lineCounter.linePos(edit.start).line - 1,
    }));
  } catch {
    // It cannot be written safely, so this one is for the person to change.
    return undefined;
  }
}
