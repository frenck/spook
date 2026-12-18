import type { EditorClient } from "../protocol/client.ts";
import { functionCatalog } from "./template-functions.ts";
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
  return {
    functions: cached(
      async () =>
        capabilities.includes("template.functions")
          ? functionCatalog(
              await client.request("spook/editor/template_functions"),
            )
          : [],
      30_000,
    ),
    actions: cached(async () => {
      const services = await client.request("get_services");
      return { services, actions: actionCatalog(services) };
    }, 15_000),
    entities: cached(
      async () => entityCatalog(await client.request("get_states")),
      5_000,
    ),
  };
}

export type HomeData = ReturnType<typeof homeData>;
