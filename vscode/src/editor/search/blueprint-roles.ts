import type { BlueprintKind } from "../blueprints/catalog.ts";
import { managedInputEntities } from "../blueprints/entity-inputs.ts";
import {
  type BlueprintInstance,
  instance,
} from "../configuration/blueprints/inputs.ts";
import type { HomeData } from "../home/home-data.ts";
import type { SearchFile, SearchResults } from "./home-search.ts";

export async function blueprintRoles(
  results: SearchResults,
  id: string,
  blueprints: HomeData["blueprints"],
  current: () => boolean,
) {
  const roles = new Map<SearchFile, Set<number>>();
  const groups = new Map<BlueprintKind, Map<SearchFile, BlueprintInstance>>();
  for (const file of new Set(results.hits.map(({ file }) => file))) {
    const { kind } = file.ref;
    if (
      kind === "dashboard" ||
      kind === "scene" ||
      !file.text.includes("use_blueprint")
    )
      continue;
    const use = instance(file.text);
    if (!use?.inputs.size) continue;
    const group = groups.get(kind);
    if (group) group.set(file, use);
    else groups.set(kind, new Map([[file, use]]));
  }
  await Promise.all(
    [...groups].map(async ([kind, files]) => {
      // The roles are an extra. Without them, the results have no label.
      const installed = await blueprints(kind).catch(() => []);
      if (!current()) return;
      for (const [file, use] of files) {
        const matching = installed.filter((item) => item.path === use.path);
        if (matching.length !== 1) continue;
        const offsets = managedInputEntities(file.text, use, matching[0])
          .filter((hit) => hit.id === id)
          .map((hit) => hit.start);
        if (offsets.length) roles.set(file, new Set(offsets));
      }
    }),
  );
  return roles;
}
