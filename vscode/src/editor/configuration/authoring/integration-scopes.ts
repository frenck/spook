import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";

import { t } from "../../../i18n.ts";
import { readableKey } from "../../home/domain-names.ts";
import { sectionDomain } from "../package-scope.ts";
import type { Fields } from "./configuration-key.ts";
import catalog from "./integrations.json" with { type: "json" };
import platforms from "./platform-migrations.json" with { type: "json" };

type Field = Partial<IntegrationSchema> & {
  deprecated?: boolean;
  required?: boolean;
  type?: string;
  options?: string[];
};
type IntegrationSchema = {
  fields: Record<string, Field>;
  closed?: boolean;
  list?: boolean;
  named?: boolean;
  platforms?: Record<string, IntegrationSchema>;
};
type Domain = Field & { name: string; empty?: boolean };
function domains(): Record<string, Domain> {
  return catalog.domains;
}
export const platformDomains = new Set(
  Object.keys(platforms).map((key) => key.split(".")[0]),
);
export const catalogVersion = catalog.version;
export function integrationSections(): Fields {
  const result: Fields = {};
  for (const [domain, meta] of Object.entries(domains())) {
    if (meta.deprecated) continue;
    result[domain] = [
      meta.name,
      meta.empty
        ? t("Enable this integration with an empty YAML section.")
        : meta.platforms
          ? t("Configure a YAML platform for {0}.", meta.name)
          : t(
              "Configure {0} in YAML. Options reflect Home Assistant {1}.",
              meta.name,
              catalog.version,
            ),
    ];
  }
  return result;
}

// Dedicated providers know these richer shapes, including blueprint instances.
const dedicated = new Set([
  "automation",
  "script",
  "template",
  "homeassistant",
  "frontend",
  "lovelace",
  "scene",
  "group",
  "schedule",
  "timer",
  "counter",
  "input_boolean",
  "input_button",
  "input_datetime",
  "input_number",
  "input_select",
  "input_text",
]);
export function catalogDomain(domain: string) {
  return !dedicated.has(domain) && Object.hasOwn(domains(), domain)
    ? domains()[domain]
    : undefined;
}

const integrationAreas = new Set([
  "root",
  "package",
  "homeassistant",
  "packages",
]);

// Most files hold automations or scripts, and those never have these scopes.
export function hasIntegrations(area: string) {
  return integrationAreas.has(area) || !!catalogDomain(area.split(":")[0]);
}

function literalMap(node: unknown, skipMerged: boolean): node is YAMLMap {
  return (
    isMap(node) && !node.tag && !node.anchor && (!skipMerged || !node.has("<<"))
  );
}

export function* integrationRoots(
  node: unknown,
  area: string,
  skipMerged = false,
): Generator<YAMLMap> {
  if (!literalMap(node, skipMerged)) return;
  if (area === "root" || area === "package") yield node;
  if (area === "root" || area === "homeassistant") {
    const settings = area === "root" ? node.get("homeassistant", true) : node;
    if (literalMap(settings, skipMerged))
      yield* integrationRoots(
        settings.get("packages", true),
        "packages",
        skipMerged,
      );
  } else if (area === "packages") {
    for (const { key, value } of node.items) {
      // A merge contains package names one level above the integration keys.
      if (isScalar(key) && key.value === "<<") continue;
      yield* integrationRoots(value, "package", skipMerged);
    }
  }
}

export type Scope = {
  map: YAMLMap;
  domain: string;
  schema: IntegrationSchema;
  // The platform it is, or is a part of.
  platform?: string;
  // The key it is behind, when that is not the one of the integration.
  field?: string;
  // A platform that is not in the catalog, so the schema says next to nothing.
  isCustom?: boolean;
};
function* walk(
  node: unknown,
  domain: string,
  field: Field,
  skipMerged: boolean,
  named = false,
  parent: Pick<Scope, "platform" | "field"> = {},
): Generator<Scope> {
  if (!field.fields) return;
  if (field.list && isSeq(node) && !node.tag && !node.anchor) {
    for (const item of node.items)
      if (isMap(item))
        yield* walk(item, domain, field, skipMerged, false, parent);
    return;
  }
  if (!literalMap(node, skipMerged)) return;
  if (field.named && !named) {
    for (const { value } of node.items)
      yield* walk(value, domain, field, skipMerged, true, parent);
    return;
  }
  let schema: IntegrationSchema = { ...field, fields: field.fields };
  let isCustom = false;
  let { platform } = parent;
  const platforms = field.platforms;
  if (platforms) {
    const marker = node.get("platform", true);
    const id =
      isScalar(marker) &&
      !marker.tag &&
      !marker.anchor &&
      typeof marker.value === "string"
        ? marker.value
        : "";
    const known = Object.hasOwn(platforms, id) ? platforms[id] : undefined;
    isCustom = !!id && !known;
    platform = id;
    // Custom platforms are valid even if absent from the bundled suggestions.
    schema = {
      fields: {
        ...known?.fields,
        platform: { options: Object.keys(platforms) },
      },
    };
  }
  yield { map: node, domain, schema, isCustom, ...parent, platform };
  for (const { key, value } of node.items) {
    if (
      !isScalar(key) ||
      key.tag ||
      typeof key.value !== "string" ||
      !Object.hasOwn(schema.fields, key.value)
    )
      continue;
    const child = schema.fields[key.value];
    if (child.fields)
      yield* walk(value, domain, child, skipMerged, false, {
        platform,
        field: key.value,
      });
  }
}

export function* integrationScopes(
  root: unknown,
  area: string,
  skipMerged = false,
): Generator<Scope> {
  for (const map of integrationRoots(root, area, skipMerged)) {
    for (const { key, value } of map.items) {
      if (!isScalar(key) || key.tag || typeof key.value !== "string") continue;
      const domain = sectionDomain(key.value);
      const field = catalogDomain(domain);
      if (field) yield* walk(value, domain, field, skipMerged);
    }
  }
  const [domain, named] = area.split(":");
  const field = catalogDomain(domain);
  if (field && (!named || (named === "named" && field.named)))
    yield* walk(root, domain, field, skipMerged, !!named);
}

// The sections of which the catalog has no fields. Most are of a custom
// integration.
export function* unknownSections(root: unknown, area: string) {
  for (const map of integrationRoots(root, area)) {
    for (const { key, value } of map.items) {
      if (!isScalar(key) || key.tag || typeof key.value !== "string") continue;
      const domain = sectionDomain(key.value);
      const known = catalogDomain(domain);
      const isKnown =
        dedicated.has(domain) ||
        known?.platforms ||
        Object.keys(known?.fields ?? {}).length;
      if (!isKnown) yield value;
    }
  }
}

export function integrationFields(
  schema: IntegrationSchema,
  domain: string,
): Fields {
  return Object.fromEntries(
    Object.entries(schema.fields)
      .filter(([, field]) => !field.deprecated)
      .map(([key, field]) => {
        const detail = [
          field.required ? t("Required") : "",
          field.type === "port" ? "port (1 to 65535)" : field.type,
          field.list ? "list" : field.fields ? "mapping" : "",
          key !== "platform" && field.options?.join(", "),
        ]
          .filter(Boolean)
          .join(" · ");
        return [
          key,
          [
            readableKey(key),
            [
              domains()[domain].name,
              detail,
              "Home Assistant " + catalog.version,
            ]
              .filter(Boolean)
              .join(" · "),
          ],
        ];
      }),
  );
}
