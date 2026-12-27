import { isMap, isScalar, type YAMLMap } from "yaml";

import { pairOf } from "../../yaml/plain.ts";
import type { Span } from "../../yaml/spans.ts";
import { instanceOf } from "../blueprints/inputs.ts";
import { type BlueprintReader, resolveBlueprint } from "../blueprints/usage.ts";
import type { ConfigurationDocument } from "../sections.ts";
import { type IdOwner, idOwners } from "./owners.ts";

type Source = {
  path: string;
  data: BlueprintReader & { area(path: string): string | undefined };
};
// The problem is shown on the first key.
type MissingId = Span & { owner: IdOwner };

// Whether nothing else gives an automation its ID. A blueprint can have one for
// what is made from it, so without that blueprint nobody can tell.
export async function isWithoutId(source: Source, map: YAMLMap) {
  if (!map.has("use_blueprint")) return true;
  const instance = instanceOf(map);
  if (!instance) return false;
  const found = await resolveBlueprint(source, {
    ...instance,
    domain: "automation",
  });
  return found?.model?.hasId === false;
}

// The automations in a file that have no ID. An empty one counts too.
export async function automationsWithoutId(
  doc: ConfigurationDocument,
  source: Source,
): Promise<MissingId[]> {
  const area = source.data.area(source.path);
  if (!area) return [];

  const missing: MissingId[] = [];
  for (const owner of idOwners(doc, area)) {
    const { node, key, domain } = owner;
    // A merge can bring an ID along.
    if (domain !== "automation" || !isMap(node) || node.has("<<")) continue;
    const pair = pairOf(node, key);
    if (pair && !(isScalar(pair.value) && pair.value.value === null)) continue;
    const first = pair?.key ?? node.items[0]?.key;
    if (!isScalar(first) || !first.range) continue;
    if (!(await isWithoutId(source, node))) continue;
    missing.push({ owner, start: first.range[0], end: first.range[1] });
  }
  return missing;
}
