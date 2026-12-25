import { isAlias, isNode, isSeq, type YAMLMap } from "yaml";

import { t } from "../../../i18n.ts";
import { typo } from "../../validation/input-schema.ts";
import { literal, type Problem } from "../dashboard-problem.ts";
import { referenceSource } from "../reference-source.ts";
import { conditionFields, conditionTypes } from "./catalog.ts";
import { visibilityRows } from "./rows.ts";
import { valueProblems } from "./values.ts";

function correction(
  token: NonNullable<ReturnType<typeof literal>>,
  choices: Record<string, string>,
  kind: "condition" | "field",
): Problem | undefined {
  const { start, end, value } = token;
  if (Object.hasOwn(choices, value)) return;
  const matches = Object.keys(choices).filter((name) =>
    typo(value.toLowerCase(), name),
  );
  if (matches.length !== 1) return;
  const replacement = matches[0];
  return {
    start,
    end,
    code: "dashboard.visibility." + kind,
    message: t(
      "Possible typo in visibility {0}. Did you mean “{1}”?",
      kind,
      replacement,
    ),
    replacement,
  };
}

function check(row: YAMLMap, type: string): string | undefined {
  const has = (key: string) => row.get(key) != null;
  switch (type) {
    case "screen":
      if (!has("media_query"))
        return t("Specify a CSS media query with “media_query”.");
      break;
    case "user":
      if (!has("users"))
        return t("List the users who should see this item under “users”.");
      break;
    case "view_columns":
      if (!has("min") && !has("max"))
        return t("Set a column limit with “min” or “max”.");
      break;
    case "and":
    case "or":
    case "not":
      if (!has("conditions"))
        return t("List nested visibility checks under “conditions”.");
      break;
    case "state":
      if (!has("state") && !has("state_not"))
        return t(
          "Choose a state to match with “state” or exclude with “state_not”.",
        );
      break;
    case "numeric_state": {
      if (!has("above") && !has("below"))
        return t("Set a numeric limit with “above” or “below”.");
      const above = row.get("above");
      const below = row.get("below");
      if (
        typeof above === "number" &&
        typeof below === "number" &&
        above >= below
      )
        return t(
          "This condition can never match. “above” must be less than “below”.",
        );
      break;
    }
    case "time": {
      const days = row.get("weekdays", true);
      if (
        !row.get("after") &&
        !row.get("before") &&
        (!has("weekdays") || (isSeq(days) && !days.items.length))
      )
        return t("Set “after”, “before” or at least one weekday.");
      for (const field of ["after", "before"]) {
        const time = row.get(field);
        if (typeof time !== "string" || !time || /\{[{%#]|\[\[/.test(time))
          continue;
        const [hour, minute, second = 0] = time.split(":").map(Number);
        if (
          !/^\d+:\d+(:\d+)?$/.test(time) ||
          hour > 23 ||
          minute > 59 ||
          second > 59
        )
          return t(
            'Set “{0}” to a clock time such as "08:00" or "08:00:30".',
            field,
          );
      }
      const after = row.get("after");
      if (
        typeof after === "string" &&
        /^\d+:\d+(:\d+)?$/.test(after) &&
        after === row.get("before")
      )
        return t("Use different times for “after” and “before”.");
      break;
    }
    case "location":
      if (has("locations") && (has("target") || has("match_mode")))
        return t(
          "Use “locations” on its own or select zones with “target” and “match_mode”.",
        );
      if (
        !has("locations") &&
        !has("target") &&
        (!has("away") || row.get("away") === false)
      )
        return t("Choose zones with “target” or set “away” to true.");
  }
}

export function visibilityProblems(
  text: string,
  parsed?: ReturnType<typeof referenceSource>,
): Problem[] {
  if (!text.includes("visibility") && !text.includes("conditions")) return [];
  const source = parsed ?? referenceSource(text);
  if (!source) return [];
  const result: Problem[] = [];
  for (const row of visibilityRows(source.root, source.safe)) {
    const token = literal(row.get("condition", true), text);
    if (!token) continue;
    const type = token.value;
    // Newer frontends and server-side conditions may know more types.
    if (!Object.hasOwn(conditionTypes, type)) {
      const issue = correction(token, conditionTypes, "condition");
      if (issue) result.push(issue);
      continue;
    }
    const fields = conditionFields(type);
    let corrected = false;
    for (const { key } of row.items) {
      const name = literal(key, text);
      if (!name || name.value === "entity_id" || name.value === "locations")
        continue;
      const issue = correction(name, fields, "field");
      if (!issue?.replacement || row.has(issue.replacement)) continue;
      if (issue.replacement === "entity" && row.has("entity_id")) continue;
      if (issue.replacement === "state" && row.has("state_not")) continue;
      if (issue.replacement === "state_not" && row.has("state")) continue;
      if (
        type === "location" &&
        row.has("locations") &&
        ["target", "match_mode"].includes(issue.replacement)
      )
        continue;
      result.push(issue);
      corrected = true;
    }
    result.push(...valueProblems(row, text));
    if (
      corrected ||
      row.items.some(
        ({ value }) =>
          isAlias(value) || (isNode(value) && (value.anchor || value.tag)),
      )
    )
      continue;
    const message = check(row, type);
    if (message)
      result.push({
        start: token.start,
        end: token.end,
        code: "dashboard.visibility.rule",
        message,
      });
  }
  return result.sort((a, b) => a.start - b.start);
}
