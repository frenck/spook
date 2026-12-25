import { t } from "../../../i18n.ts";
import {
  isAlias,
  isCollection,
  isMap,
  isScalar,
  visit,
  type YAMLMap,
} from "yaml";
import { typo } from "../../validation/input-schema.ts";
import { gestureAction, gestureActions } from "./catalog.ts";
import { dashboardActions } from "../dashboard-position.ts";
import { parseDashboard } from "../reference-source.ts";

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
  parsed?: ReturnType<typeof parseDashboard>,
): GestureProblem[] {
  if (!text.includes("_action")) return [];
  const doc = parsed ?? parseDashboard(text);
  const root = doc.contents;
  if (!isMap(root) || doc.errors.length || doc.warnings.length) return [];
  let indirect = false;
  visit(doc, (_, node) => {
    if (
      isAlias(node) ||
      ((isScalar(node) || isCollection(node)) && (node.tag || node.anchor)) ||
      (isMap(node) && node.has("<<"))
    ) {
      indirect = true;
      return visit.BREAK;
    }
  });
  if (indirect) return [];

  const problems: GestureProblem[] = [];
  for (const row of dashboardActions(root, true)) {
    const node = row.get("action", true);
    if (
      !isScalar(node) ||
      !node.range ||
      typeof node.value !== "string" ||
      !/^[a-zA-Z][a-zA-Z0-9._-]*$/.test(node.value)
    )
      continue;
    const action = node.value;
    const quote =
      node.type === "QUOTE_SINGLE" || node.type === "QUOTE_DOUBLE" ? 1 : 0;
    const start = node.range[0] + quote;
    const end = node.range[1] - quote;
    if (text.slice(start, end) !== action) continue;
    if (!gestureAction(action)) {
      const matches = gestureActions.filter(({ key }) =>
        typo(action.toLowerCase(), key),
      );
      const replacement = matches.length === 1 ? matches[0].key : undefined;
      problems.push({
        start,
        end,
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
        start,
        end,
        code: "dashboard.missing_action_field",
        message: t("The “{0}” action needs a “{1}” value.", action, field),
      });
  }
  return problems;
}
