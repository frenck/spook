import {
  isCollection,
  isMap,
  isScalar,
  isSeq,
  type Scalar,
  visit,
  type YAMLMap,
} from "yaml";

import { configurationSections } from "../authoring/domains.ts";
import {
  integrationScopes,
  unknownSections,
} from "../authoring/integration-scopes.ts";
import { templateKeys } from "../authoring/template-keys.ts";
import { mayHoldSections } from "../package-scope.ts";
import {
  cachedAnalysis,
  configurationYaml,
  isUnreadable,
} from "../sections.ts";

export type IdOwner = {
  // An item of a list that has no key yet is no mapping.
  node: YAMLMap | Scalar;
  key: "id" | "unique_id";
  // Unknown when Spook has no fields for it.
  domain?: string;
  // Leaving it out is normal, or Spook does not know whether it is allowed. An
  // ID only belongs here once somebody wrote the key for it.
  onlyWhenAsked?: boolean;
};

// Under `id`, most integrations keep the address of a device.
export function idKey(domain: string | undefined): IdOwner["key"] {
  return domain === "automation" || domain === "scene" || domain === "person"
    ? "id"
    : "unique_id";
}

// An item that is empty, or has a key of which only a part is typed.
function isStarted(row: unknown): row is Scalar {
  return (
    isScalar(row) &&
    !row.tag &&
    !row.anchor &&
    row.type === "PLAIN" &&
    /^\w*$/.test(row.source ?? "")
  );
}

function* automationsOrScenes(
  domain: string,
  node: unknown,
  isInPlatform = false,
): Generator<YAMLMap | Scalar> {
  const rows = isSeq(node) ? node.items : [node];
  for (const row of rows) {
    if (isMap(row) && row.has("platform")) {
      // Scenes can also be in the list of the platform they are for.
      if (
        domain === "scene" &&
        !isInPlatform &&
        row.get("platform") === "homeassistant"
      )
        yield* automationsOrScenes(domain, row.get("states", true), true);
    } else if (isMap(row) || (isSeq(node) && isStarted(row))) yield row;
  }
}

// Everything in a file that takes an ID of its own. A trigger has an `id` too,
// but that is a name to use in a condition.
export const idOwners = cachedAnalysis((doc, area = "fragment"): IdOwner[] => {
  const yaml = configurationYaml(doc);
  if (isUnreadable(yaml, doc.getText())) return [];
  const { contents } = yaml;
  const owners: IdOwner[] = [];

  function collect(domain: string, node: unknown) {
    const key = idKey(domain);
    if (domain === "automation" || domain === "scene") {
      for (const row of automationsOrScenes(domain, node))
        owners.push({ node: row, key, domain });
    } else if (domain === "template")
      for (const { map, fields, isBlock } of templateKeys(node))
        // On a block it goes in front of the ID of every entity in there.
        if (Object.hasOwn(fields, key))
          owners.push({ node: map, key, domain, onlyWhenAsked: isBlock });
  }
  if (mayHoldSections(area))
    configurationSections(contents, collect, area, collect);
  else collect(area, contents);

  function collectUnknown(node: unknown) {
    if (!isCollection(node)) return;
    visit(node, {
      Map(_, map) {
        owners.push({ node: map, key: "unique_id", onlyWhenAsked: true });
      },
    });
  }
  for (const { map, domain, schema, isCustom } of integrationScopes(
    contents,
    area,
  )) {
    const key = idKey(domain);
    if (isCustom) collectUnknown(map);
    else if (Object.hasOwn(schema.fields, key))
      owners.push({ node: map, key, domain });
  }
  for (const node of unknownSections(contents, area)) collectUnknown(node);
  return owners;
});
