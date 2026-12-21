import type { TextDocument } from "vscode";
import { isNode, isMap, isScalar, isSeq, visit } from "yaml";
import { behaviorDiff } from "./copilot-behavior.ts";
import { configurationYaml } from "./configuration/sections.ts";
import type { Recording } from "./runs/trace-viewer.ts";
import { jinjaPosition } from "./templates/template-position.ts";

// Never return arbitrary mapping keys (including entity IDs and variable names).
const fields = new Set(
  "alias description mode max trigger triggers condition conditions action actions sequence variables fields choose default if then else repeat parallel delay wait_template wait_for_trigger timeout target data entities views cards strategy use_blueprint enabled".split(
    " ",
  ),
);

export function selection(doc: TextDocument, offset: number) {
  const tree = configurationYaml(doc);
  if (tree.errors.length)
    return { status: "unavailable", reason: "Fix YAML syntax first." };
  const blocks: { field: string; line: number; items?: number }[] = [];
  let template = false;
  visit(tree, {
    Pair(_, pair) {
      const value = pair.value;
      if (
        !isNode(value) ||
        !value.range ||
        !isScalar(pair.key) ||
        !pair.key.range
      )
        return;
      if (offset < pair.key.range[0] || offset >= value.range[2])
        return visit.SKIP;
      const field = String(pair.key.value);
      if (fields.has(field))
        blocks.push({
          field,
          line: doc.positionAt(pair.key.range[0]).line + 1,
          ...(isSeq(value) && { items: value.items.length }),
        });
    },
    Scalar(_, node) {
      if (
        node.range &&
        node.range[0] <= offset &&
        offset < node.range[1] &&
        typeof node.value === "string" &&
        /{[{%#]/.test(node.value)
      )
        template = true;
    },
  });
  const position = template
    ? jinjaPosition(doc.getText(), offset, tree)
    : undefined;
  return {
    cursorLine: doc.positionAt(offset).line + 1,
    blocks: blocks.slice(-12),
    template,
    ...(position && {
      expression: position.kind,
      localBindings: position.locals?.size,
    }),
  };
}

// The tree identifies the editor revision. Saving can advance the draft base
// independently, so compare it too. Keep only the latest sanitized result.
type Tree = ReturnType<typeof configurationYaml>;
const comparisons = new WeakMap<
  Tree,
  { original: string; kind: string; result: ReturnType<typeof compareDraft> }
>();

export function draftDiff(
  doc: TextDocument,
  original: string | undefined,
  kind: string,
) {
  if (original === undefined || original.length > 1_000_000)
    return {
      status: "unavailable",
      reason: "No bounded saved base for this draft.",
    };
  const text = doc.getText();
  if (text === original) return { changed: false };
  const after = configurationYaml(doc);
  const cached = comparisons.get(after);
  if (cached?.original === original && cached.kind === kind)
    return cached.result;
  const result = compareDraft(doc, text, after, original, kind);
  comparisons.set(after, { original, kind, result });
  return result;
}

function compareDraft(
  doc: TextDocument,
  text: string,
  after: Tree,
  original: string,
  kind: string,
) {
  const base = { version: 0, getText: () => original };
  const before = configurationYaml(base);
  return {
    ...textDiff(before, after, original, text),
    ...(kind === "automation" &&
      original && {
        behavior: behaviorDiff(base, doc, 0, kind),
      }),
  };
}

function textDiff(before: Tree, after: Tree, original: string, text: string) {
  if (
    before.errors.length ||
    after.errors.length ||
    !isMap(before.contents) ||
    !isMap(after.contents)
  )
    return { changed: true, comparison: "Structure unavailable" };
  function parts(tree: typeof before, source: string) {
    const parts = new Map<string, string>();
    if (isMap(tree.contents))
      for (const { key, value } of tree.contents.items) {
        if (isScalar(key) && key.range)
          parts.set(
            String(key.value),
            source.slice(key.range[0], value?.range?.[1] ?? key.range[1]),
          );
      }
    return parts;
  }
  const a = parts(before, original),
    b = parts(after, text);
  const changes = [];
  let otherFields = 0;
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    if (a.get(key) === b.get(key)) continue;
    if (!fields.has(key)) otherFields++;
    else
      changes.push({
        field: key,
        change: !a.has(key) ? "added" : !b.has(key) ? "removed" : "modified",
      });
  }
  return {
    changed: true,
    comparison:
      "Top-level text against draft base, including formatting. Comments or ordering may differ.",
    changes,
    otherFields,
  };
}

export type Snapshot = Recording & { index: number };
export function traceSummary(doc: TextDocument, recording: Snapshot) {
  const { run, steps, index, ranges, domain } = recording;
  // Outcomes are fixed labels produced by trace-data. Details, paths, timestamps
  // and variables may contain private data and never leave the viewer.
  const start = Math.max(0, Math.min(index - 9, steps.length - 20));
  return {
    domain,
    outcome: run.outcome,
    selectedStep: steps[index] ? index + 1 : undefined,
    total: steps.length,
    truncated: steps.length > 20,
    steps: steps.slice(start, start + 20).map((step, i) => {
      const span = ranges.get(step.path);
      return {
        step: start + i + 1,
        outcome: step.outcome,
        failed: step.failed,
        ...(span && { line: doc.positionAt(span.start).line + 1 }),
      };
    }),
  };
}
