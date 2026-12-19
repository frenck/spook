import type { EditorClient } from "../../protocol/client.ts";
import { cached } from "./cache.ts";

// A hover link may be invoked from any editor. Only open known documentation
// sites and paths. Never forward a URL supplied by a workspace or a manifest.
export function documentationUrl(path: unknown) {
  if (path === "spook") return "https://spook.boo/";
  if (
    typeof path !== "string" ||
    !/^\/(?:actions|building-blocks|conditions|dashboards|docs|integrations|triggers)\/[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*\/?(?:#[a-z0-9_-]+)?$/.test(
      path,
    ) ||
    path.split("/").some((part) => part === "." || part === "..")
  )
    return;
  return "https://www.home-assistant.io" + path;
}

export function actionDocumentation(client: Pick<EditorClient, "request">) {
  const sources = new Map<string, () => Promise<string | undefined>>();
  return async (id: string, translated: boolean) => {
    if (!/^[a-z0-9_]+\.[a-z0-9_]+$/.test(id)) return;
    const domain = id.split(".")[0];
    let load = sources.get(domain);
    if (!load) {
      load = cached(async () => {
        const manifest = await client.request<{
          domain: string;
          documentation?: string;
        }>("manifest/get", { integration: domain });
        if (manifest?.domain !== domain) return;
        const url = manifest.documentation?.replace(/\/$/, "");
        if (domain === "spook" && url === "https://spook.boo") return "spook";
        if (url === "https://www.home-assistant.io/integrations/" + domain)
          return "/integrations/" + domain + "/";
      }, 300_000);
      sources.set(domain, load);
    }
    const path = await load().catch(() => undefined);
    // User-created scripts and notification services have no individual page.
    if (!path || path === "spook" || !translated) return path;
    return "/actions/" + id + "/";
  };
}
