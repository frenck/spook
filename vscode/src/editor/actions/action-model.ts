import { compareNames, compareText } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { fieldSuggestions } from "../completion/action-fields.ts";
import { actionMetadata } from "../home/action-catalog.ts";
import { domainName, type DomainTitles } from "../home/domain-names.ts";
import type { HomeData } from "../home/home-data.ts";
import { operationCard } from "../hover/input-cards.ts";

export type Catalog = Awaited<ReturnType<HomeData["actions"]>>;
export type Action = Catalog["actions"][number];
export type Domain = { domain: string; name: string; actions: Action[] };

export function actionGroups(
  actions: Action[],
  filter: string,
  titles?: DomainTitles,
) {
  const words = filter
    .toLowerCase()
    .split(/[\s._-]+/)
    .filter(Boolean);
  const groups = new Map<string, Domain>();
  for (const action of actions) {
    // Classic triggers and conditions have no integration prefix.
    const domain = action.id.includes(".")
      ? action.id.split(".")[0]
      : "built-in";
    const group = groups.get(domain);
    const name = group?.name ?? domainName(domain, titles);
    if (words.length) {
      const search = [name, action.id, action.name, action.description]
        .join(" ")
        .toLowerCase();
      if (!words.every((word) => search.includes(word))) continue;
    }
    if (group) group.actions.push(action);
    else groups.set(domain, { domain, name, actions: [action] });
  }
  for (const group of groups.values())
    group.actions.sort(
      (a, b) =>
        compareNames(a.name ?? a.id, b.name ?? b.id) || compareText(a.id, b.id),
    );
  return [...groups.values()].sort(
    (a, b) => compareNames(a.name, b.name) || compareText(a.domain, b.domain),
  );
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
