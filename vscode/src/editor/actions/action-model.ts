import { mapping } from "../../protocol/values.ts";
import { fieldSuggestions } from "../completion/action-fields.ts";
import { actionMetadata } from "../home/action-catalog.ts";
import type { HomeData } from "../home/home-data.ts";
import { operationCard } from "../hover/input-cards.ts";

export type Catalog = Awaited<ReturnType<HomeData["actions"]>>;
export type Action = Catalog["actions"][number];
export type Domain = { domain: string; actions: Action[] };

export function actionGroups(actions: Action[], filter: string) {
  const words = filter
    .toLowerCase()
    .split(/[\s._-]+/)
    .filter(Boolean);
  const groups = new Map<string, Domain>();
  for (const action of actions) {
    if (words.length) {
      const search = [action.id, action.name, action.description]
        .join(" ")
        .toLowerCase();
      if (!words.every((word) => search.includes(word))) continue;
    }
    const domain = action.id.split(".")[0];
    const group = groups.get(domain);
    if (group) group.actions.push(action);
    else groups.set(domain, { domain, actions: [action] });
  }
  return [...groups.values()];
}

// Only identifiers already in this home's catalog may request a schema.
export async function actionDetails(data: HomeData, id: string) {
  const { services, actions } = await data.actions();
  if (!actions.some((action) => action.id === id)) return;
  const meta = actionMetadata(services, id);
  const fields = fieldSuggestions(services, id, [], await data.schema(id));
  const card = operationCard("action", id, meta, fields);
  const target = mapping(meta?.target)
    ? "device" in meta.target && !("entity" in meta.target)
      ? "device_id"
      : "entity_id"
    : undefined;
  const response = mapping(meta?.response) && meta.response.optional === false;
  return { id, fields, card, target, response };
}
export type Details = NonNullable<Awaited<ReturnType<typeof actionDetails>>>;
