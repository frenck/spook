import { isScalar, isSeq, type YAMLMap } from "yaml";

import { t } from "../../../i18n.ts";
import { typo } from "../../validation/input-schema.ts";
import { literal, type Problem } from "../dashboard-problem.ts";
import { visibilityChoices } from "./catalog.ts";

export function valueProblems(row: YAMLMap, text: string): Problem[] {
  if (
    row.tag ||
    row.anchor ||
    row.has("<<") ||
    row.items.some(({ key }) => !isScalar(key) || key.tag || key.anchor)
  )
    return [];
  const condition = literal(row.get("condition", true), text)?.value;
  const time = condition === "time";
  if (!time && (condition !== "location" || row.has("locations"))) return [];
  const field = time ? "weekdays" : "match_mode";
  const node = row.get(field, true);
  const items = time
    ? isSeq(node) && !node.tag && !node.anchor
      ? node.items
      : []
    : [node];
  const choices = Object.keys(
    visibilityChoices({ kind: "option", condition, field }),
  );
  const values = items.map((item) => literal(item, text));
  const present = new Set(values.map((item) => item?.value));
  const result: Problem[] = [];
  for (const item of values) {
    if (!item || choices.includes(item.value)) continue;
    const { start, end, value } = item;
    const matches = choices.filter((choice) =>
      typo(value.toLowerCase(), choice),
    );
    // A hidden or dynamic sibling might already specify the suggested day.
    const replacement =
      matches.length === 1 &&
      !present.has(undefined) &&
      !present.has(matches[0])
        ? matches[0]
        : undefined;
    result.push({
      start,
      end,
      code: "dashboard.visibility.option",
      message:
        (time ? t("Unknown weekday.") : t("Unknown location match mode.")) +
        (replacement
          ? t(" Did you mean “{0}”?", replacement)
          : t(" Choose {0}.", choices.join(", "))),
      ...(replacement && { replacement }),
    });
  }
  return result;
}
