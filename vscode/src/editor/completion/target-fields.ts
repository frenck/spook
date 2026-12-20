import type { Entity } from "../home/entities.ts";
import type { HomeData } from "../home/home-data.ts";
import { fieldMatch } from "../targets/entity-filter.ts";
import { actionTargets } from "./action-targets.ts";
import { entityOptions, hasEntityOptions } from "./entity-options.ts";
import type { Field } from "./action-fields.ts";
import { fieldItem, type Suggestion } from "./completion-items.ts";

export type Source = { text: string; offset: number };

export async function selectedEntities(
  data: HomeData,
  source: Source,
  action: string,
  key: boolean,
) {
  const ids = new Set(actionTargets(source.text, source.offset, action, key));
  if (!ids.size) return [];
  const entities = (await data.entities().catch(() => [])).filter(({ id }) =>
    ids.has(id),
  );
  return ids.size === entities.length ? entities : [];
}

export function sharedOptions(
  action: string,
  field: string,
  entities: Entity[],
) {
  if (!entities.length) return;
  const lists = entities.map(
    (entity) => new Set(entityOptions(action, field, entity)),
  );
  if (lists.some((list) => !list.size)) return;
  const [first, ...others] = lists;
  const label =
    entities.length === 1
      ? entities[0].name || entities[0].id
      : `All ${entities.length} selected entities`;
  return [...first]
    .filter((value) => others.every((options) => options.has(value)))
    .map((value) => ({ value, label }));
}

export function fieldSupport(filter: unknown, entities: Entity[]) {
  if (!entities.length || !filter) return;
  const results = entities.map((entity) => fieldMatch(filter, entity));
  if (results.includes("unknown")) return;
  const matches = results.filter((result) => result === "yes").length;
  return {
    matches,
    label:
      entities.length === 1
        ? (matches ? "Supported" : "Not supported") +
          " by " +
          (entities[0].name || entities[0].id)
        : `${matches} of ${entities.length} selected entities support this field`,
  };
}

export async function targetFields(
  data: HomeData,
  source: Source | undefined,
  action: string,
  fields: Field[],
  metadata: Map<string, Record<string, unknown>>,
) {
  const filtered = fields.some((field) => metadata.get(field.id)?.filter);
  const entities =
    source && filtered
      ? await selectedEntities(data, source, action, true)
      : [];
  const items: Suggestion[] = [];
  for (const field of fields) {
    const support = fieldSupport(metadata.get(field.id)?.filter, entities);
    if (support?.matches === 0 && !field.required) continue;
    const item = fieldItem(field);
    if (action === "script.turn_on" && field.id === "variables")
      item.opensMapping = true;
    if (hasEntityOptions(action, field.id)) item.suggestValues = true;
    if (support && support.matches < entities.length)
      item.detail = [support.label, item.detail].filter(Boolean).join(" · ");
    items.push(item);
  }
  return items;
}
