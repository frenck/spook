import type { EditorClient } from "../protocol/client.ts";
import { functionCatalog } from "./template-functions.ts";
import { inputFields, type InputField } from "./input-schema.ts";
import { actionCatalog } from "./action-catalog.ts";
import { entityCatalog } from "./entities.ts";

// Share requests across editors and keystrokes, but never across connections.
function cached<T>(load: () => Promise<T>, lifetime: number) {
  let pending: Promise<T> | undefined;
  let expires = 0;
  return () => {
    if (!pending || Date.now() >= expires) {
      expires = Infinity;
      pending = load().then(
        (result) => {
          expires = Date.now() + lifetime;
          return result;
        },
        (error) => {
          pending = undefined;
          throw error;
        },
      );
    }
    return pending;
  };
}

export function homeData(
  client: Pick<EditorClient, "request">,
  capabilities: string[] = [],
) {
  const schemas = new Map<string, () => Promise<Map<string, InputField>>>();
  function loadActions() {
    return cached(async () => {
      const services = await client.request("get_services");
      return { services, actions: actionCatalog(services) };
    }, 15_000);
  }
  let actions = loadActions();
  const supportsSchemas = capabilities.includes("action.schema");
  return {
    supportsSchemas,
    invalidateActions() {
      schemas.clear();
      actions = loadActions();
    },
    async schema(action: string) {
      if (!supportsSchemas) return new Map<string, InputField>();
      let load = schemas.get(action);
      if (!load) {
        load = cached(async () => {
          const result = await client.request<{ schema: unknown }>(
            "spook/editor/action_schema",
            { action },
          );
          return inputFields(result?.schema);
        }, 30_000);
        if (schemas.size >= 128) schemas.delete(schemas.keys().next().value!);
        schemas.set(action, load);
      }
      return load().catch(() => new Map<string, InputField>());
    },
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
