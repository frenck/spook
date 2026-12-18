import type { EditorClient } from "../protocol/client.ts";
import { cached, schemaCache } from "./cache.ts";
import { platformData } from "./platform-data.ts";
import { structureCatalog } from "./structure.ts";
import { functionCatalog } from "./template-functions.ts";
import type { InputField } from "./input-schema.ts";
import { actionCatalog } from "./action-catalog.ts";
import { entityCatalog } from "./entities.ts";

export function homeData(
  client: Pick<EditorClient, "request"> &
    Partial<Pick<EditorClient, "subscribe">>,
  capabilities: string[] = [],
) {
  const schemas = schemaCache((action) =>
    client.request("spook/editor/action_schema", { action }),
  );
  function loadActions() {
    return cached(async () => {
      const services = await client.request("get_services");
      return { services, actions: actionCatalog(services) };
    }, 15_000);
  }
  let actions = loadActions();
  const supportsSchemas = capabilities.includes("action.schema");
  return {
    platforms: platformData(client, capabilities),
    supportsPlatforms: capabilities.includes("platform.schema"),
    supportsSchemas,
    invalidateActions() {
      schemas.clear();
      actions = loadActions();
    },
    async schema(action: string) {
      if (!supportsSchemas) return new Map<string, InputField>();
      return schemas.get(action);
    },
    structure: cached(
      async () =>
        capabilities.includes("yaml.structure")
          ? structureCatalog(await client.request("spook/editor/structure"))
          : undefined,
      300_000,
    ),
    functions: cached(
      async () =>
        capabilities.includes("template.functions")
          ? functionCatalog(
              await client.request("spook/editor/template_functions"),
            )
          : [],
      30_000,
    ),
    actions: () => actions(),
    entities: cached(
      async () => entityCatalog(await client.request("get_states")),
      5_000,
    ),
  };
}

export type HomeData = ReturnType<typeof homeData>;

// Short cache lifetimes also cover homes where event subscriptions fail.
export function watchActions(
  client: Pick<EditorClient, "subscribe">,
  data: HomeData,
) {
  const subscriptions = ["service_registered", "service_removed"].map(
    (event_type) =>
      client
        .subscribe("subscribe_events", { event_type }, data.invalidateActions)
        .catch(() => undefined),
  );
  return () => {
    for (const subscription of subscriptions)
      void subscription.then((stop) => stop?.());
  };
}
