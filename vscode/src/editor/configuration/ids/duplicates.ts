import { automationDefinitions } from "../../navigation/entities/automations.ts";
import {
  type Definition,
  literalId,
} from "../../navigation/entities/literal-id.ts";
import { sceneDefinitions } from "../../navigation/entities/scenes.ts";
import { templateDefinitions } from "../../navigation/entities/templates.ts";
import type { Span } from "../../yaml/spans.ts";
import {
  integrationScopes,
  type Scope,
} from "../authoring/integration-scopes.ts";
import { type ConfigurationDocument, configurationYaml } from "../sections.ts";
import { idKey } from "./owners.ts";

type DuplicateId = Span & { first: Span };

// Behind each key of these is a kind of entity.
const kindsOfEntity = new Set(["command_line", "mqtt", "rest"]);
// These make one kind of entity, without a key that names it.
const madeBy: Partial<Record<string, string>> = {
  generic_hygrostat: "humidifier",
  sql: "sensor",
};

// What an ID has to be unique in: the kind of entity, and the integration it is
// from. Nothing when Spook cannot tell those.
function registryOf({ domain, platform, field }: Scope) {
  if (domain === "person") return domain;
  if (platform) return domain + "." + platform;
  const kind = kindsOfEntity.has(domain) ? field : madeBy[domain];
  return kind && kind + "." + domain;
}

// The IDs that something of the same kind further up in the file has already.
export function duplicateIds(
  doc: ConfigurationDocument,
  area: string | undefined,
  path: string,
): DuplicateId[] {
  if (!area) return [];
  const { contents, errors } = configurationYaml(doc);
  if (errors.length) return [];

  const seen = new Map<string, Map<string, Span>>();
  const duplicates: DuplicateId[] = [];
  function add(
    registry: string,
    { uniqueId, start, end }: Omit<Definition, "domain">,
  ) {
    const ids = seen.get(registry) ?? new Map<string, Span>();
    seen.set(registry, ids);
    const first = ids.get(uniqueId);
    if (first) duplicates.push({ start, end, first });
    else ids.set(uniqueId, { start, end });
  }

  for (const definition of [
    ...automationDefinitions(doc, area, path),
    ...sceneDefinitions(doc, area, path),
  ])
    add(definition.domain, definition);
  for (const definition of templateDefinitions(doc, area))
    add(definition.domain + ".template", definition);

  const text = doc.getText();
  for (const scope of integrationScopes(contents, area, true)) {
    const key = idKey(scope.domain);
    if (!Object.hasOwn(scope.schema.fields, key)) continue;
    const id = literalId(scope.map.get(key, true), text, "template");
    const registry = registryOf(scope);
    if (id && registry) add(registry, id);
  }
  return duplicates;
}
