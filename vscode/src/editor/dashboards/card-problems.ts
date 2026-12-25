import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";

import { t } from "../../i18n.ts";
import { typo } from "../validation/input-schema.ts";
import { cardFields } from "./card-fields.ts";
import { cardSlots } from "./card-position.ts";
import { indirect, missingFields } from "./card-requirements.ts";
import { cardTypes } from "./card-types.ts";
import { literal, type Problem } from "./dashboard-problem.ts";
import { referenceSource } from "./reference-source.ts";

const nonempty = new Set([
  "history-graph",
  "statistics-graph",
  "entity-filter",
  "calendar",
  "logbook",
]);
const lists = new Set([
  "cards",
  "conditions",
  "entities",
  "elements",
  "geo_location_sources",
  "state_filter",
]);
export function cardProblems(
  text: string,
  source = referenceSource(text),
): Problem[] {
  const results: Problem[] = [];
  if (!source) return results;
  function report(row: YAMLMap, key: string, code: string, message: string) {
    const pair = row.items.find(
      ({ key: node }) => isScalar(node) && node.value === key,
    );
    const field = literal(pair?.key, text);
    if (field)
      results.push({
        start: field.start,
        end: field.end,
        code,
        message,
      });
  }

  function list(row: YAMLMap, key: string) {
    const node = row.get(key, true);
    return isSeq(node) && !indirect(node) ? node : undefined;
  }

  function checkFilters(row: YAMLMap) {
    if (list(row, "conditions") && list(row, "state_filter"))
      report(
        row,
        "state_filter",
        "dashboard.card.conflict",
        t(
          "Use either conditions or state_filter at this level of the Entity filter card.",
        ),
      );
  }

  const inherited = new Set<YAMLMap>();
  for (const row of cardSlots(source.root, source.safe)) {
    const token = literal(row.get("type", true), text);
    if (!token || !Object.hasOwn(cardTypes, token.value)) continue;
    const { value: type, start, end } = token;
    const fields = cardFields(type);
    const title = t(cardTypes[type].title);
    const provided = new Set<string>();
    for (const { key } of row.items) {
      const name = literal(key, text);
      if (!name || name.value.length < 3 || Object.hasOwn(fields, name.value))
        continue;
      const matches = Object.keys(fields).filter((field) =>
        typo(name.value.toLowerCase(), field),
      );
      if (matches.length !== 1 || row.has(matches[0])) continue;
      const replacement = matches[0];
      provided.add(replacement);
      results.push({
        start: name.start,
        end: name.end,
        code: "dashboard.card.field",
        message: t(
          "Possible typo in the {0} card. Did you mean “{1}”?",
          title,
          replacement,
        ),
        replacement,
      });
    }
    if (type === "entity-filter") {
      const child = row.get("card", true);
      if (isMap(child)) inherited.add(child);
      checkFilters(row);
      for (const entity of list(row, "entities")?.items ?? [])
        if (isMap(entity) && source.safe.has(entity)) checkFilters(entity);
    }
    const showAll = row.get("show_all", true);
    if (
      type === "map" &&
      isScalar(showAll) &&
      showAll.value === true &&
      !indirect(showAll) &&
      (list(row, "entities") || list(row, "geo_location_sources"))
    )
      report(
        row,
        "show_all",
        "dashboard.card.conflict",
        t(
          "Use show_all without entities or geo_location_sources on the Map card.",
        ),
      );
    if (inherited.has(row)) provided.add("entities");
    const missing = missingFields(row, type, provided);
    const keys = Object.keys(fields);
    if (type === "logbook") keys.push("entities");
    for (const key of keys) {
      if (!lists.has(key) && key !== "card") continue;
      if (key === "state_filter" && type !== "entity-filter") continue;
      const node = row.get(key, true);
      if (
        !node ||
        (isScalar(node) && node.value === null) ||
        indirect(node) ||
        !node.range
      )
        continue;
      const list = lists.has(key);
      if (
        isSeq(node) &&
        !node.items.length &&
        key === "entities" &&
        nonempty.has(type)
      ) {
        results.push({
          start: node.range[0],
          end: node.range[1],
          code: "dashboard.card.required",
          message: t("Add at least one entity to the {0} card.", title),
        });
        continue;
      }
      if ((list && !isSeq(node)) || (key === "card" && !isMap(node))) {
        report(
          row,
          key,
          "dashboard.card.shape",
          t(
            "The {0} card expects {1} under “{2}”.",
            title,
            list ? t("a list") : t("a single card mapping"),
            key,
          ),
        );
      }
    }
    if (missing.length)
      results.push({
        start,
        end,
        code: "dashboard.card.required",
        message: t(
          "The {0} card needs {1}.",
          title,
          missing
            .map((group) => group.map((key) => "“" + key + "”").join(t(" or ")))
            .join(t(" and ")),
        ),
      });
  }
  return results.sort((a, b) => a.start - b.start);
}
