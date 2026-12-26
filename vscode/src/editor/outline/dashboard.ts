import { isMap, isScalar, visit } from "yaml";

import { t } from "../../i18n.ts";
import { entityUses } from "../explore/entity-at.ts";
import { dashboardOutline } from "../navigation/dashboard-outline.ts";
import { trimOutline } from "../navigation/outline.ts";
import type { OutlineItem } from "../navigation/outline-item.ts";
import { parseYaml } from "../yaml/parse.ts";
import type { Span } from "../yaml/spans.ts";
import type { Content } from "./content.ts";

export function dashboardContent(text: string): Content {
  const { contents } = parseYaml(text);
  const uses = entityUses(text, "dashboard");
  if (!isMap(contents)) return { structure: [], uses };

  const headers = new Set<number>();
  const types = new Set<number>();
  const opaque: Span[] = [];
  visit(contents, {
    Map(_, map) {
      const type = map.get("type", true);
      const custom = isScalar(type) && String(type.value).startsWith("custom:");
      if (map.has("strategy") || custom) {
        // Keep the label and original ranges, but don't interpret options
        // such as cards or entities inside a third-party component.
        if (map.range) opaque.push({ start: map.range[0], end: map.range[1] });
        map.items = map.items.filter(
          ({ key }) =>
            isScalar(key) &&
            ["type", "title", "name", "path", "subview", "strategy"].includes(
              String(key.value),
            ),
        );
        return visit.SKIP;
      }
      if (isScalar(type) && type.range) types.add(type.range[0]);
      const header = map.get("header", true);
      const card = isMap(header) && header.get("card", true);
      if (isMap(card) && card.range) headers.add(card.range[0]);
    },
  });

  function describe(item: OutlineItem) {
    if (
      types.has(item.selectionStart) &&
      (item.kind === "card" || item.kind === "badge" || item.kind === "entity")
    )
      item.name =
        item.name[0].toUpperCase() + item.name.slice(1).replace(/[-_]/gu, " ");
    if (headers.has(item.start)) item.name = t("Header") + " › " + item.name;
    if (item.kind === "badge" && !item.detail) item.detail = t("Badge");
    item.children.forEach(describe);
  }
  const structure = trimOutline(text, dashboardOutline(contents));
  structure.forEach(describe);

  // The generic entity scanner also finds templates in custom options.
  if (!opaque.length || !uses) return { structure, uses };
  let index = 0;
  return {
    structure,
    uses: uses
      .sort((a, b) => a.start - b.start)
      .filter(({ start }) => {
        while (index < opaque.length && opaque[index].end <= start) index++;
        return index === opaque.length || start < opaque[index].start;
      }),
  };
}
