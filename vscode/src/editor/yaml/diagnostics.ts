import { isMap, isNode, isScalar, isSeq, parseDocument, visit } from "yaml";

import { t } from "../../i18n.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import { type Mistake, yamlMistakes } from "./mistakes/mistakes.ts";
import type { Span } from "./spans.ts";

export type Problem = Span & {
  message: string;
  code?: string;
  original?: string;
  evidence?: number;
};

// At EOF the YAML parser may point one character past the document.
function within(text: string, { start, end }: Span): Span {
  const first = Math.max(0, Math.min(start, text.length - 1));
  return { start: first, end: Math.min(text.length, Math.max(first + 1, end)) };
}

export function syntaxProblem(text: string, mistake: Mistake): Problem {
  const { message, original, evidence } = mistake;
  return {
    ...within(text, mistake),
    message,
    code: "yaml.syntax",
    ...(original && { original }),
    ...(evidence && { evidence }),
  };
}

export function diagnostics(
  text: string,
  kind: DocumentKind,
  doc = parseDocument(text, { stringKeys: true, prettyErrors: false }),
): Problem[] {
  const problems = yamlMistakes(text, kind, doc).map((mistake) =>
    syntaxProblem(text, mistake),
  );
  function report(start: number, end: number, message: string) {
    problems.push({ ...within(text, { start, end }), message });
  }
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
    report(start, start + 1, t("The draft must be a YAML mapping."));
    return problems;
  }

  visit(doc, {
    Alias(_, node) {
      mark(node, t("Replace this YAML alias with the value it references."));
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
          t("Use a quoted string for numbers outside the JSON number range."),
        );
    },
  });
  if (problems.length) return problems;

  const keys = new Map(
    root.items.map(({ key }) => [isScalar(key) ? key.value : undefined, key]),
  );
  const first = root.items[0]?.key;
  if (kind === "scene") {
    if (root.has("id"))
      mark(
        keys.get("id"),
        t("Spook keeps the stored ID separately. Remove the top-level id."),
      );
    const name: unknown = root.get("name");
    if (typeof name !== "string" || !name.trim())
      mark(keys.get("name") ?? first, t("Give the scene a name."));
    const entities = root.get("entities", true);
    if (!isMap(entities) || !entities.items.length)
      mark(
        keys.get("entities") ?? first,
        t("Add at least one entity and its desired state under entities."),
      );
    return problems;
  }
  if (kind === "dashboard") {
    const views = root.get("views", true);
    if (root.has("views")) {
      if (!isSeq(views))
        mark(keys.get("views"), t("Dashboard views must be a list."));
      else
        for (const view of views.items)
          if (!isMap(view)) mark(view, t("Each view must be a mapping."));
    }
    if (root.has("strategy")) {
      const strategy = root.get("strategy", true);
      const type = isMap(strategy) && strategy.get("type");
      if (typeof type !== "string" || !type.trim())
        mark(
          keys.get("strategy"),
          t("A dashboard strategy needs a non-empty type."),
        );
      if (isSeq(views) && views.items.length)
        mark(
          keys.get("views"),
          t(
            "A strategy generates its own views. Remove the explicit views or the strategy.",
          ),
        );
    } else if (!root.has("views"))
      mark(first, t("Add views or a strategy to the dashboard."));
    return problems;
  }

  if (root.has("id"))
    mark(
      keys.get("id"),
      t("Spook keeps the stored ID separately. Remove the top-level id."),
    );
  if (root.has("use_blueprint")) return problems;

  // Home Assistant accepts a single mapping and treats a null section as an empty list.
  const checkSection = (key: string, legacy?: string) => {
    const name = legacy && !root.has(key) ? legacy : key;
    if (!root.has(name)) {
      mark(first, t("Add the required {0} section.", key));
      return;
    }
    const section = root.get(name, true);
    if (isScalar(section) && section.value === null) return;
    for (const item of isSeq(section) ? section.items : [section])
      if (!isMap(item))
        mark(item, t("Each item in {0} must be a mapping.", name));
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
