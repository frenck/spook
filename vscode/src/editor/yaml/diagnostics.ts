import { isMap, isNode, isScalar, isSeq, parseDocument, visit } from "yaml";
import type { DocumentKind } from "../drafts/draft.ts";

type Problem = { start: number; end: number; message: string; code?: string };

export function diagnostics(text: string, kind: DocumentKind): Problem[] {
  const doc = parseDocument(text, { stringKeys: true, prettyErrors: false });
  const problems: Problem[] = [];
  function report(start: number, end: number, message: string, code?: string) {
    // At EOF the YAML parser may point one character past the document.
    start = Math.max(0, Math.min(start, text.length - 1));
    end = Math.min(text.length, Math.max(start + 1, end));
    problems.push({ start, end, message, ...(code && { code }) });
  }
  for (const { pos, message } of doc.errors)
    report(pos[0], pos[1], message, "yaml.syntax");
  for (const { pos, message } of doc.warnings) report(pos[0], pos[1], message);
  if (problems.length) return problems;

  const root = doc.contents;
  function mark(node: unknown, message: string) {
    const range = isNode(node) ? node.range : undefined;
    const start = range?.[0] ?? 0;
    report(start, range?.[1] ?? start + 1, message);
  }
  if (!isMap(root)) {
    const start = root?.range?.[0] ?? 0;
    report(start, start + 1, "The draft must be a YAML mapping.");
    return problems;
  }

  visit(doc, {
    Alias(_, node) {
      mark(node, "Replace this YAML alias with the value it references.");
    },
    Scalar(_, node) {
      const n = node.value;
      if (
        typeof n === "number" &&
        (!Number.isFinite(n) ||
          (Number.isInteger(n) && !Number.isSafeInteger(n)))
      )
        mark(
          node,
          "Use a quoted string for numbers outside the JSON number range.",
        );
    },
  });
  if (problems.length) return problems;

  const keys = new Map(
    root.items.map(({ key }) => [isScalar(key) ? key.value : undefined, key]),
  );
  const first = root.items[0]?.key;
  if (kind === "dashboard") {
    const views = root.get("views", true);
    if (root.has("views")) {
      if (!isSeq(views))
        mark(keys.get("views"), "Dashboard views must be a list.");
      else
        for (const view of views.items)
          if (!isMap(view)) mark(view, "Each view must be a mapping.");
    }
    if (root.has("strategy")) {
      const strategy = root.get("strategy", true);
      const type = isMap(strategy) && strategy.get("type");
      if (typeof type !== "string" || !type.trim())
        mark(
          keys.get("strategy"),
          "A dashboard strategy needs a non-empty type.",
        );
      if (isSeq(views) && views.items.length)
        mark(
          keys.get("views"),
          "A strategy generates its own views. Remove the explicit views or the strategy.",
        );
    } else if (!root.has("views"))
      mark(first, "Add views or a strategy to the dashboard.");
    return problems;
  }

  if (root.has("id"))
    mark(
      keys.get("id"),
      "Spook keeps the stored ID separately. Remove the top-level id.",
    );
  if (root.has("use_blueprint")) return problems;

  // Home Assistant accepts a single mapping and treats a null section as an empty list.
  const checkSection = (key: string, legacy?: string) => {
    const name = legacy && !root.has(key) ? legacy : key;
    if (!root.has(name)) {
      mark(first, `Add the required ${key} section.`);
      return;
    }
    const section = root.get(name, true);
    if (isScalar(section) && section.value === null) return;
    for (const item of isSeq(section) ? section.items : [section])
      if (!isMap(item)) mark(item, `Each item in ${name} must be a mapping.`);
  };
  if (kind === "script") checkSection("sequence");
  else {
    checkSection("triggers", "trigger");
    checkSection("actions", "action");
  }
  return problems;
}

// These rules require an explicit prohibition in the connected home's schema.
export function isFieldError(code?: string) {
  return (
    code === "action.required" ||
    code === "action.response_required" ||
    code === "action.response_unsupported" ||
    code === "trigger.required" ||
    code === "condition.required" ||
    code === "input.length" ||
    code === "action.field" ||
    code === "action.conflict" ||
    code === "trigger.field" ||
    code === "condition.field"
  );
}
