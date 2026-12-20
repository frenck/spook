import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";
import platforms from "./platform-migrations.json" with { type: "json" };
import catalog from "./integrations.json" with { type: "json" };
import type { Fields } from "./configuration-key.ts";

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
const domains: Record<string, Domain> = catalog.domains;
export const platformDomains = new Set(
  Object.keys(platforms).map((key) => key.split(".")[0]),
);
export const catalogVersion = catalog.version;
export const integrationSections: Fields = Object.fromEntries(
  Object.entries(domains)
    .filter(([, meta]) => !meta.deprecated)
    .map(([domain, meta]) => [
      domain,
      [
        meta.name,
        meta.empty
          ? "Enable this integration with an empty YAML section."
          : meta.platforms
            ? "Configure a YAML platform for " + meta.name + "."
            : "Configure " +
              meta.name +
              " in YAML. Options reflect Home Assistant " +
              catalog.version +
              ".",
      ],
    ]),
);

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
  return !dedicated.has(domain) && Object.hasOwn(domains, domain)
    ? domains[domain]
    : undefined;
}

export function* integrationRoots(
  node: unknown,
  area: string,
): Generator<YAMLMap> {
  if (!isMap(node) || node.tag || node.anchor) return;
  if (area === "root" || area === "package") yield node;
  if (area === "root" || area === "homeassistant") {
    const settings = area === "root" ? node.get("homeassistant", true) : node;
    if (isMap(settings) && !settings.tag && !settings.anchor)
      yield* integrationRoots(settings.get("packages", true), "packages");
  } else if (area === "packages") {
    for (const { value } of node.items)
      yield* integrationRoots(value, "package");
  }
}

type Scope = { map: YAMLMap; domain: string; schema: IntegrationSchema };
function* walk(
  node: unknown,
  domain: string,
  field: Field,
  named = false,
): Generator<Scope> {
  if (!field.fields) return;
  if (field.list && isSeq(node) && !node.tag && !node.anchor) {
    for (const item of node.items)
      if (isMap(item)) yield* walk(item, domain, field);
    return;
  }
  if (!isMap(node) || node.tag || node.anchor) return;
  if (field.named && !named) {
    for (const { value } of node.items) yield* walk(value, domain, field, true);
    return;
  }
  let schema: IntegrationSchema = { ...field, fields: field.fields };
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
    // Custom platforms are valid even if absent from the bundled suggestions.
    schema = {
      fields: {
        ...known?.fields,
        platform: { options: Object.keys(platforms) },
      },
    };
  }
  yield { map: node, domain, schema };
  for (const { key, value } of node.items) {
    if (
      !isScalar(key) ||
      key.tag ||
      typeof key.value !== "string" ||
      !Object.hasOwn(schema.fields, key.value)
    )
      continue;
    const child = schema.fields[key.value];
    if (child.fields) yield* walk(value, domain, child);
  }
}

export function* integrationScopes(
  root: unknown,
  area: string,
): Generator<Scope> {
  for (const map of integrationRoots(root, area)) {
    for (const { key, value } of map.items) {
      if (!isScalar(key) || key.tag || typeof key.value !== "string") continue;
      const domain = key.value.split(" ")[0];
      const field = catalogDomain(domain);
      if (field) yield* walk(value, domain, field);
    }
  }
  const [domain, named] = area.split(":");
  const field = catalogDomain(domain);
  if (field && (!named || (named === "named" && field.named)))
    yield* walk(root, domain, field, !!named);
}

export function integrationFields(
  schema: IntegrationSchema,
  domain: string,
): Fields {
  return Object.fromEntries(
    Object.entries(schema.fields)
      .filter(([, field]) => !field.deprecated)
      .map(([key, field]) => {
        const title = key.replaceAll("_", " ");
        const detail = [
          field.required ? "Required" : "",
          field.type,
          field.list ? "list" : field.fields ? "mapping" : "",
          key !== "platform" && field.options?.join(", "),
        ]
          .filter(Boolean)
          .join(" · ");
        return [
          key,
          [
            title.charAt(0).toUpperCase() + title.slice(1),
            [domains[domain].name, detail, "Home Assistant " + catalog.version]
              .filter(Boolean)
              .join(" · "),
          ],
        ];
      }),
  );
}
