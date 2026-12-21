import { homeAssistantLanguage } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import type { EditorClient } from "../../protocol/client.ts";
import type { Entity } from "./entities.ts";
import { cached } from "./cache.ts";

type Metadata = Record<string, unknown>;
type Category =
  "title" | "services" | "triggers" | "conditions" | "entity_component";

// Descriptions are shipped separately from the service and platform schemas.
// A resource can label an existing item, never introduce one into the catalog.
export function translations(
  client: Pick<EditorClient, "request">,
  language: string | undefined,
  category: Category,
) {
  return cached(async () => {
    if (!language) return;
    try {
      const result = await client.request<{ resources: unknown }>(
        "frontend/get_translations",
        { language: homeAssistantLanguage(language), category },
      );
      if (mapping(result?.resources)) return result.resources;
    } catch {
      // The frontend integration is optional.
    }
  }, 300_000);
}

// Resolve only states already offered by the entity. No entity IDs or
// observed values are sent to the frontend translation endpoint.
export function stateLabels(
  client: Pick<EditorClient, "request">,
  language: string | undefined,
) {
  const load = translations(client, language, "entity_component");
  return async () => {
    const resources = await load();
    return (entity: Entity, state: string): string | undefined => {
      if (
        !resources ||
        state === "unknown" ||
        state === "unavailable" ||
        !/^[a-zA-Z0-9_-]+$/.test(state)
      )
        return;
      const domain = entity.id.split(".")[0];
      for (const key of [entity.deviceClass, "_"]) {
        if (!key || !/^[a-z0-9_]+$/.test(key)) continue;
        const id = `component.${domain}.entity_component.${key}.state.${state}`;
        if (!Object.hasOwn(resources, id)) continue;
        const label = resources[id];
        if (
          typeof label === "string" &&
          label.length <= 160 &&
          label.trim() &&
          !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}{}<>]|\$\(|\]\(/u.test(label)
        )
          return label.trim();
      }
    };
  };
}

export function translatedMetadata(
  meta: Metadata,
  resources: Metadata,
  prefix: string,
) {
  function label(item: Metadata, key: string) {
    const result = { ...item };
    for (const field of ["name", "description"]) {
      const text = resources[key + "." + field];
      if (typeof text === "string" && text.trim()) result[field] = text.trim();
    }
    return result;
  }

  function fields(items: Metadata, grouped = false): Metadata {
    return Object.fromEntries(
      Object.entries(items).map(([id, field]) => {
        if (!mapping(field)) return [id, field];
        if (!grouped && mapping(field.fields))
          return [id, { ...field, fields: fields(field.fields, true) }];
        return [id, label(field, prefix + ".fields." + id)];
      }),
    );
  }

  const result = label(meta, prefix);
  if (mapping(meta.fields)) result.fields = fields(meta.fields);
  return result;
}

export function translatedServices(services: unknown, resources?: Metadata) {
  if (!resources || !mapping(services)) return services;
  return Object.fromEntries(
    Object.entries(services).map(([domain, group]) => {
      if (!mapping(group)) return [domain, group];
      const entries = Object.entries(group).map(([id, meta]) => [
        id,
        mapping(meta)
          ? translatedMetadata(
              meta,
              resources,
              `component.${domain}.services.${id}`,
            )
          : meta,
      ]);
      return [domain, Object.fromEntries(entries)];
    }),
  );
}
