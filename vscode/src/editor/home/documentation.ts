import { referral } from "../../referral.ts";
import type { EditorClient } from "../../protocol/client.ts";
import { cached } from "./cache.ts";

// A hover link may be invoked from any editor. Only open known documentation
// sites and paths. Never forward a URL supplied by a workspace or a manifest.
export function documentationUrl(path: unknown) {
  if (path === "spook") return referral("https://spook.boo/");
  if (
    typeof path !== "string" ||
    !/^\/(?:actions|building-blocks|conditions|dashboards|docs|integrations|template-functions|triggers)\/[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*\/?(?:#[a-z0-9_-]+)?$/.test(
      path,
    ) ||
    path.split("/").some((part) => part === "." || part === "..")
  )
    return;
  return referral("https://www.home-assistant.io" + path);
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

// These are the classic platforms with standalone pages on home-assistant.io.
// The editor still gets its platform names and input schemas from the home.
const pages = {
  trigger: new Set(
    "conversation device event geo_location homeassistant mqtt numeric_state persistent_notification state tag template time time_pattern webhook".split(
      " ",
    ),
  ),
  condition: new Set(
    "and device not numeric_state or state sun template time trigger zone".split(
      " ",
    ),
  ),
};

export function platformPage(
  scope: "trigger" | "condition",
  id: string,
  integration?: string,
) {
  if (
    !pages[scope].has(id) &&
    !(
      /^[a-z0-9_]+\.[a-z0-9_]+$/.test(id) &&
      integration === "/integrations/" + id.split(".")[0] + "/"
    )
  )
    return;
  return "/" + scope + "s/" + id + "/";
}

const lightSections = new Map([
  ["brightness_step", "brightness-step-value"],
  ["brightness_step_pct", "brightness-step"],
  ["rgbw_color", "rgbw-color"],
  ["rgbww_color", "rgbww-color"],
]);

export function inputDocumentation(page: string | undefined, field?: string) {
  if (
    !page ||
    !/^\/(actions|triggers|conditions)\/[a-z0-9_.]+\/$/.test(page) ||
    !field ||
    !/^[a-z0-9_]+$/.test(field)
  )
    return page;
  const section =
    page === "/actions/light.turn_on/" ? lightSections.get(field) : undefined;
  return page + "#" + (section ?? field);
}
