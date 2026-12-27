import { mapping } from "../../protocol/values.ts";
import { parseDraft } from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";
import {
  blueprintIndex,
  type BlueprintKind,
  type InstalledBlueprint,
} from "./catalog.ts";
import { blueprintIssues } from "./issues.ts";
import { blueprintValueIssues } from "./values.ts";
import { resolvedInputs } from "./visibility.ts";

// Resolve only the edited instance. Other documents share the cached catalog.
export async function instanceCatalog(
  text: string,
  kind: BlueprintKind,
  data: Pick<HomeData, "blueprints">,
): Promise<InstalledBlueprint[]> {
  if (!text.includes("use_blueprint")) return [];
  const installed = await data.blueprints(kind);
  let use;
  try {
    use = parseDraft(text, kind).use_blueprint;
  } catch {
    // Completions also run while a key or value is only partly typed.
    return installed;
  }
  if (!mapping(use) || typeof use.path !== "string") return installed;
  const values = new Map(mapping(use.input) ? Object.entries(use.input) : []);
  return installed.map((item) =>
    item.path === use.path
      ? { ...item, inputs: resolvedInputs(item.inputs, values) }
      : item,
  );
}

export async function installedBlueprints(
  data: HomeData,
  kind: BlueprintKind,
  text: string,
) {
  try {
    return blueprintIndex(await instanceCatalog(text, kind, data));
  } catch {
    // The home gave no answer, so nothing is known about its blueprints.
    return;
  }
}

export async function checkBlueprint(
  text: string,
  kind: BlueprintKind,
  data: Pick<HomeData, "blueprints">,
  cancelled: () => boolean,
) {
  // A home that does not answer is no problem of this draft.
  const installed = await instanceCatalog(text, kind, data).catch(() => []);
  if (!installed.length || cancelled()) return [];
  return [
    ...blueprintIssues(text, installed),
    ...blueprintValueIssues(text, installed),
  ];
}
