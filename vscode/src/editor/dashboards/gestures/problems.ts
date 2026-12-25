import { isMap, isScalar, type YAMLMap } from "yaml";

import { t } from "../../../i18n.ts";
import { typo } from "../../validation/input-schema.ts";
import { parseYaml, type YamlDocument } from "../../yaml/parse.ts";
import { isPlain } from "../../yaml/plain.ts";
import { textRange } from "../../yaml/text-range.ts";
import { dashboardActions } from "../dashboard-position.ts";
import { gestureAction, gestureActions } from "./catalog.ts";

type GestureProblem = {
  start: number;
  end: number;
  code: string;
  message: string;
  replacement?: string;
};

function missing(row: YAMLMap, key: string) {
  const value = row.get(key, true);
  return (
    !row.has(key) ||
    (isScalar(value) && (value.value === null || value.value === ""))
  );
}

function required(row: YAMLMap, action: string) {
  if (action === "navigate" && missing(row, "navigation_path"))
    return "navigation_path";
  if (action === "url" && missing(row, "url_path")) return "url_path";
  // The frontend falls back to service for both action spellings.
  if (
    (action === "perform-action" || action === "call-service") &&
    missing(row, "perform_action") &&
    missing(row, "service")
  )
    return action === "perform-action" ? "perform_action" : "service";
}

export function gestureProblems(
  text: string,
  parsed?: YamlDocument,
): GestureProblem[] {
  if (!text.includes("_action")) return [];
  const doc = parsed ?? parseYaml(text);
  const root = doc.contents;
  if (!isMap(root) || doc.errors.length || doc.warnings.length) return [];
  if (!isPlain(doc)) return [];

  const problems: GestureProblem[] = [];
  for (const row of dashboardActions(root, true)) {
    const node = row.get("action", true);
    if (
      !isScalar(node) ||
      typeof node.value !== "string" ||
      !/^[a-zA-Z][a-zA-Z0-9._-]*$/.test(node.value)
    )
      continue;
    const action = node.value;
    const range = textRange(text, node);
    if (!range) continue;
    if (!gestureAction(action)) {
      const matches = gestureActions.filter(({ key }) =>
        typo(action.toLowerCase(), key),
      );
      const replacement = matches.length === 1 ? matches[0].key : undefined;
      problems.push({
        ...range,
        code: "dashboard.unknown_action",
        message:
          t("Unknown dashboard action.") +
          (replacement ? t(" Did you mean “{0}”?", replacement) : ""),
        ...(replacement && { replacement }),
      });
      continue;
    }
    const field = required(row, action);
    if (field)
      problems.push({
        ...range,
        code: "dashboard.missing_action_field",
        message: t("The “{0}” action needs a “{1}” value.", action, field),
      });
  }
  return problems;
}
