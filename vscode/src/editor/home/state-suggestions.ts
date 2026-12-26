import { type Entity, stateChoices, stateList } from "./entities.ts";
import type { HomeData } from "./home-data.ts";

// Different device classes can use the same raw state for different meanings.
// Show a translated label only when the matching entities agree.
export async function stateSuggestions(
  data: Pick<HomeData, "stateLabels">,
  entities: Entity[],
) {
  if (!entities.length) return [];
  const label = await data.stateLabels?.();
  const values = new Map<
    string,
    { labels: Set<string | undefined>; sources: Set<string> }
  >();
  for (const entity of entities) {
    const { options, partial } = stateList(entity);
    const listed = new Set(options);
    for (const value of stateChoices(entity)) {
      let info = values.get(value);
      if (!info) {
        info = { labels: new Set(), sources: new Set() };
        values.set(value, info);
      }
      info.labels.add(label?.(entity, value));
      if (entity.state === value) info.sources.add("Current state");
      if (listed.has(value))
        info.sources.add(
          partial ? "Advertised (partial list)" : "Advertised option",
        );
      else if (entity.state !== value) info.sources.add("Binary state");
    }
  }
  return [...values].map(([value, { labels, sources }]) => ({
    value,
    detail: [labels.size === 1 ? [...labels][0] : undefined, ...sources]
      .filter(Boolean)
      .join(" · "),
  }));
}
