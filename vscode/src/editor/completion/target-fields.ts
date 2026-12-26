import { t } from "../../i18n.ts";
import type { Entity } from "../home/entities.ts";
import type { HomeData } from "../home/home-data.ts";
import { fieldMatch } from "../targets/entity-filter.ts";
import { type Field, fieldsOf, numberValue } from "./action-fields.ts";
import { actionTargets } from "./action-targets.ts";
import { fieldItem, type Suggestion } from "./completion-items.ts";
import { entityOptions, hasEntityOptions } from "./entity-options.ts";
import { numberTarget } from "./number-target.ts";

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
  return ids.size === entities.length &&
    new Set(entities.map((entity) => entity.id)).size === ids.size
    ? entities
    : [];
}

// The form selector for input_number starts at zero and number.set_value
// uses a text box. Neither describes what the selected entity accepts.
export async function targetMetadata(
  data: HomeData,
  services: unknown,
  {
    action,
    source,
    key,
    field = "value",
  }: { action: string; source?: Source; key: boolean; field?: string },
) {
  const metadata = fieldsOf(services, action);
  if (!numberValue(action, field)) return metadata;
  const value = metadata.get(field);
  if (!value) return metadata;
  const entities = source
    ? await selectedEntities(data, source, action, key)
    : [];
  const bounds = numberTarget(action, field, entities);
  const number = bounds
    ? {
        min: bounds.min,
        max: bounds.max,
        step: bounds.step,
        unit_of_measurement: bounds.unit,
      }
    : {};
  metadata.set(field, { ...value, selector: { number } });
  return metadata;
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
      : t("All {0} selected entities", entities.length);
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
        ? t(
            matches ? "Supported by {0}" : "Not supported by {0}",
            entities[0].name || entities[0].id,
          )
        : t(
            "{0} of {1} selected entities support this field",
            matches,
            entities.length,
          ),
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
