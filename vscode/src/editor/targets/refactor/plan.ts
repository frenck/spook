import {
  isAlias,
  isMap,
  isPair,
  isScalar,
  isSeq,
  LineCounter,
  parseDocument,
  visit,
} from "yaml";
import { sections } from "../../configuration/sections.ts";
import { placeholders } from "../../configuration/tags.ts";
import {
  configurationTargets,
  scanTargets,
  type TargetReference,
} from "../target-references.ts";
import { repairEdits, type TargetDocument } from "../target-repairs.ts";

export type Input = { text: string; kind: TargetDocument };
export type Change = {
  start: number;
  end: number;
  text: string;
  line: number;
  column: number;
};

// An empty plan means no references. An unsafe file must be reported separately.
export function planChanges(
  { text, kind }: Input,
  ref: TargetReference,
  replacement: string,
): Change[] | undefined {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, {
    stringKeys: true,
    logLevel: "error",
    customTags: typeof kind === "string" ? undefined : placeholders,
    lineCounter,
  });
  if (doc.errors.length || doc.warnings.length) return;
  const refs =
    typeof kind === "string"
      ? scanTargets(text, kind)
      : configurationTargets(sections(text, kind.domain));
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
    return repairEdits(text, kind, matches, replacement).map((edit) => {
      const { line, col } = lineCounter.linePos(edit.start);
      return { ...edit, line: line - 1, column: col - 1 };
    });
  } catch {
    return undefined;
  }
}
