import { displayName } from "../../connection/home.ts";
import { readableKey } from "../home/domain-names.ts";
import type { HomeData } from "../home/home-data.ts";
import type { Scope } from "../home/platform-data.ts";
import { actionGroups, type Action } from "./action-model.ts";

export async function platformGroups(
  data: HomeData,
  scope: Scope,
  filter = "",
) {
  const [catalog, titles] = await Promise.all([
    data.platforms.catalog(scope),
    data.domainTitles(),
  ]);
  const items: Action[] = [];
  for (const [id, meta] of catalog) {
    items.push({
      id,
      name: displayName(meta.name, readableKey(id.split(".")[1] ?? id)),
      description:
        typeof meta.description === "string"
          ? meta.description.trim() || undefined
          : undefined,
    });
  }
  return actionGroups(items, filter, titles);
}
