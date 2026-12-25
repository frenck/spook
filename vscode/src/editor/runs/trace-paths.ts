import {
  isMap,
  isNode,
  isScalar,
  isSeq,
  parseDocument,
  visit,
  type YAMLMap,
} from "yaml";

type Span = { start: number; end: number };

// Home Assistant traces the validated lists, but stores the original YAML
// configuration. A single mapping or template can stand for a one-item list,
// and a key with nothing below it for a list of none.
function list(node: unknown): unknown[] {
  if (isSeq(node)) return node.items;
  const empty = node == null || (isScalar(node) && node.value === null);
  return empty ? [] : [node];
}

function section(row: YAMLMap, ...keys: string[]) {
  const found = keys.filter((key) => row.has(key));
  return found.length === 1 ? row.get(found[0], true) : undefined;
}

export function traceRanges(
  text: string,
  kind: "automation" | "script",
  paths: string[],
): Map<string, Span> {
  return indexSteps(text, kind, paths);
}

// A path is positional. Checking only its leaf could point at an identical
// entity in a different condition or an action under a changed branch.
export function draftStep(
  recorded: string,
  draft: string,
  kind: "automation" | "script",
  path: string,
): Span | undefined {
  return draftSteps(recorded, draft, kind, [path]).get(path);
}

export function draftSteps(
  recorded: string,
  draft: string,
  kind: "automation" | "script",
  paths: string[],
) {
  function locate(text: string) {
    const steps = new Map<string, string>();
    const spans = indexSteps(text, kind, paths, steps);
    const seen = new Set<string>();
    const duplicate = new Set<string>();
    for (const value of steps.values()) {
      if (seen.has(value)) duplicate.add(value);
      seen.add(value);
    }
    for (const [path, value] of steps)
      if (duplicate.has(value)) steps.delete(path);
    return { spans, steps };
  }
  const before = locate(recorded);
  const after = locate(draft);
  for (const path of after.spans.keys()) {
    const parent = path.split("/", 2).join("/");
    const value = before.steps.get(parent);
    if (!before.spans.has(path) || !value || value !== after.steps.get(parent))
      after.spans.delete(path);
  }
  return after.spans;
}

function indexSteps(
  text: string,
  kind: "automation" | "script",
  paths: string[],
  topLevel?: Map<string, string>,
): Map<string, Span> {
  const ranges = new Map<string, Span>();
  if (!paths.length) return ranges;
  const wanted = new Set(paths);
  const doc = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    keepSourceTokens: true,
  });
  const root = doc.contents;
  if (
    doc.errors.length ||
    doc.warnings.length ||
    !isMap(root) ||
    root.has("use_blueprint")
  )
    return ranges;
  const markers = new Map<unknown, number>();
  let unsafe = false;
  visit(doc, {
    Alias() {
      unsafe = true;
    },
    Scalar(_, node) {
      const value = node.value;
      if (
        typeof value === "number" &&
        (!Number.isFinite(value) ||
          (Number.isInteger(value) && !Number.isSafeInteger(value)))
      )
        unsafe = true;
    },
    Seq(_, seq) {
      const token = seq.srcToken;
      if (token?.type !== "block-seq") return;
      token.items.forEach((item, index) => {
        const dash = item.start.find((part) => part.type === "seq-item-ind");
        if (dash) markers.set(seq.items[index], dash.offset);
      });
    },
  });

  if (topLevel && (unsafe || root.has("id"))) return ranges;

  function record(path: string, node: unknown) {
    if (!isNode(node) || !node.range) return;
    if (topLevel && /^[a-z]+\/\d+$/.test(path))
      topLevel.set(path, JSON.stringify(node));
    if (!wanted.has(path)) return;
    const start = markers.get(node) ?? node.range[0];
    let end = node.range[1];
    while (end > start && /\s/.test(text[end - 1])) end--;
    if (end > start) ranges.set(path, { start, end });
  }

  function condition(path: string, node: unknown) {
    if (isScalar(node) && typeof node.value === "string") record(path, node);
    if (!isMap(node)) return;
    record(path, node);
    const type = node.get("condition");
    const nested =
      type === undefined
        ? section(node, "and", "or", "not")
        : ["and", "or", "not"].includes(String(type))
          ? node.get("conditions", true)
          : undefined;
    conditions(path + "/conditions", nested);
    list(node.get("entity_id", true)).forEach((entity, i) => {
      if (isScalar(entity)) record(path + "/entity_id/" + i, entity);
    });
  }

  function conditions(path: string, node: unknown) {
    list(node).forEach((child, i) => condition(path + "/" + i, child));
  }

  function sequence(path: string, node: unknown) {
    list(node).forEach((step, i) => {
      if (!isMap(step)) return;
      const at = path + "/" + i;
      record(at, step);
      if (
        step.has("condition") ||
        step.has("and") ||
        step.has("or") ||
        step.has("not")
      )
        condition(at, step);
      if (step.has("if")) {
        const checks = step.get("if", true);
        record(at + "/if", checks);
        conditions(at + "/if/condition", checks);
        for (const key of ["then", "else"])
          sequence(at + "/" + key, step.get(key, true));
      }
      if (step.has("choose")) {
        list(step.get("choose", true)).forEach((choice, index) => {
          if (!isMap(choice)) return;
          const branch = at + "/choose/" + index;
          record(branch, choice);
          conditions(branch + "/conditions", choice.get("conditions", true));
          sequence(branch + "/sequence", choice.get("sequence", true));
        });
        sequence(at + "/default", step.get("default", true));
      }
      const repeat = step.get("repeat", true);
      if (isMap(repeat)) {
        record(at + "/repeat", repeat);
        for (const key of ["while", "until"])
          conditions(at + "/repeat/" + key, repeat.get(key, true));
        sequence(at + "/repeat/sequence", repeat.get("sequence", true));
      }
      sequence(at + "/sequence", step.get("sequence", true));
      list(step.get("parallel", true)).forEach((branch, index) => {
        // Each parallel branch has an implicit sequence, even a lone action.
        const actions =
          isMap(branch) && branch.has("sequence")
            ? branch.get("sequence", true)
            : branch;
        sequence(at + "/parallel/" + index + "/sequence", actions);
      });
    });
  }

  if (kind === "script") sequence("sequence", root.get("sequence", true));
  else {
    // Trigger groups flatten one level, with disabled triggers still counted.
    const triggers = list(section(root, "trigger", "triggers")).flatMap(
      (node) =>
        isMap(node) && node.items.length === 1 && node.has("triggers")
          ? list(node.get("triggers", true))
          : [node],
    );
    triggers.forEach((trigger, i) => {
      if (isMap(trigger)) record("trigger/" + i, trigger);
    });
    conditions("condition", section(root, "condition", "conditions"));
    sequence("action", section(root, "action", "actions"));
  }
  return ranges;
}
