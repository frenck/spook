import type { EditorClient } from "../../protocol/client.ts";
import { mapping } from "../../protocol/values.ts";
import { cached } from "../home/cache.ts";
import { fallbackDomainIcon } from "./domain-icons.ts";

const aliases = new Set(["hass", "hassio", "hademo"]);
const identifier = /^[a-zA-Z0-9_-]{1,64}:[a-zA-Z0-9_-]{1,128}$/;

export function iconId(value: unknown): value is string {
  return typeof value === "string" && identifier.test(value);
}

export function canonicalIcon(id: string) {
  const [prefix, name] = id.split(":");
  return aliases.has(prefix) ? "mdi:" + name : id;
}

export type IconChoice = { id: string; keywords: string[] };

export function iconCatalog(raw: unknown) {
  const icons: IconChoice[] = [];
  if (!mapping(raw)) return icons;
  for (const [id, words] of Object.entries(raw)) {
    if (!iconId(id) || !Array.isArray(words)) continue;
    const keywords = words
      .filter(
        (word): word is string =>
          typeof word === "string" &&
          word.length <= 100 &&
          !/\p{Cc}/u.test(word),
      )
      .slice(0, 16);
    icons.push({ id, keywords });
  }
  return icons;
}

export function loadCatalog(client: Pick<EditorClient, "request">) {
  const load = async () =>
    iconCatalog(await client.request("spook/editor/icons"));
  let read = cached(load, 30_000);
  return (refresh = false) => {
    if (refresh) read = cached(load, 30_000);
    return read();
  };
}

export function iconChoices(icons: IconChoice[], query: string, limit = 100) {
  const colon = query.indexOf(":");
  const prefix = colon < 0 ? "" : query.slice(0, colon);
  const legacy = aliases.has(prefix);
  const needle = query.slice(colon + 1).toLowerCase();
  const words = needle.split(/[\s-]+/u);
  const buckets: IconChoice[][] = [[], [], [], []];
  for (const icon of icons) {
    const [set, name] = icon.id.split(":");
    if (prefix && set !== (legacy ? "mdi" : prefix)) continue;
    const lower = name.toLowerCase();
    const rank =
      lower === needle
        ? 0
        : lower.startsWith(needle)
          ? 1
          : lower.includes(needle)
            ? 2
            : words.every(
                  (term) =>
                    lower.includes(term) ||
                    icon.keywords.some((word) =>
                      word.toLowerCase().includes(term),
                    ),
                )
              ? 3
              : -1;
    if (rank < 0 || buckets[rank].length >= limit) continue;
    buckets[rank].push(legacy ? { ...icon, id: prefix + ":" + name } : icon);
  }
  return buckets.flat().slice(0, limit);
}

function iconResources(
  client: Pick<EditorClient, "request">,
  category: string,
) {
  return cached(async () => {
    try {
      const { resources } = await client.request<{ resources: unknown }>(
        "frontend/get_icons",
        { category },
      );
      if (mapping(resources)) return resources;
    } catch {
      // Older homes may have no icons for this category.
    }
  }, 300_000);
}

export function domainIcons(client: Pick<EditorClient, "request">) {
  const load = iconResources(client, "entity_component");
  return async (
    source: string | { id: string; deviceClass?: string; state?: string },
  ) => {
    const domain =
      typeof source === "string" ? source : source.id.split(".")[0];
    const { deviceClass, state } = typeof source === "string" ? {} : source;
    const group = (await load())?.[domain];
    function resolve(resource: unknown) {
      if (!mapping(resource)) return;
      const active = state && mapping(resource.state) && resource.state[state];
      if (iconId(active)) return active;
      if (iconId(resource.default)) return resource.default;
    }
    if (deviceClass) {
      const icon =
        resolve(mapping(group) && group[deviceClass]) ??
        fallbackDomainIcon(deviceClass);
      if (icon) return icon;
    }
    return resolve(mapping(group) && group._) ?? fallbackDomainIcon(domain);
  };
}

// Resolve IDs against the home's icon resources. Never send text from the
// editor as the integration name, even for an incomplete action.
export function operationIcons(client: Pick<EditorClient, "request">) {
  const sources = {
    service: iconResources(client, "services"),
    trigger: iconResources(client, "triggers"),
    condition: iconResources(client, "conditions"),
  };
  return async (kind: "action" | "trigger" | "condition", id: string) => {
    if (!/^[a-z0-9_]+\.[a-z0-9_]+$/.test(id)) return;
    const [domain, name] = id.split(".");
    const key = kind === "action" ? "service" : kind;
    const group = (await sources[key]())?.[domain];
    const entry = mapping(group) && group[name];
    const icon = mapping(entry) && entry[key];
    return iconId(icon) ? icon : undefined;
  };
}
