import { isMap, isPair, isScalar, visit } from "yaml";
import { configurationSections } from "../../configuration/authoring/domains.ts";
import {
  configurationYaml,
  type ConfigurationDocument,
} from "../../configuration/sections.ts";

// These integrations load the YAML mapping key as CONF_ID and use it
// directly as the registry unique ID. Legacy YAML groups do not.
export const helperDomains = new Set([
  "input_boolean",
  "input_button",
  "input_datetime",
  "input_number",
  "input_select",
  "input_text",
  "timer",
  "counter",
]);
const nullable = new Set([
  "input_boolean",
  "input_button",
  "input_text",
  "timer",
  "counter",
]);
const containers = new Set(["root", "homeassistant", "package", "packages"]);

type Definition = {
  domain: string;
  uniqueId: string;
  start: number;
  end: number;
};
const slug = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;

function settings(value: unknown) {
  return (
    isMap(value) &&
    !value.tag &&
    !value.anchor &&
    !value.has("<<") &&
    !value.has("id")
  );
}

export function helperDefinitions(
  doc: ConfigurationDocument,
  area: string | undefined,
  path: string,
): Definition[] {
  if (
    !area ||
    (!containers.has(area) && !helperDomains.has(area.split(":")[0]))
  )
    return [];
  const { contents, errors } = configurationYaml(doc);
  if (errors.length) return [];
  if (area.endsWith(":named")) {
    // !include_dir_named gives an empty file an empty mapping.
    const domain = area.slice(0, -6);
    const uniqueId = path
      .split("/")
      .at(-1)
      ?.match(/^(.+)\.yaml$/)?.[1];
    if (
      !helperDomains.has(domain) ||
      !uniqueId ||
      !slug.test(uniqueId) ||
      uniqueId === "secrets" ||
      (contents && !settings(contents))
    )
      return [];
    const [start, end] = contents?.range ?? [0, 0];
    return [{ domain, uniqueId, start, end }];
  }
  const definitions: Definition[] = [];
  function collect(domain: string, node: unknown) {
    if (!isMap(node) || node.tag || node.anchor || node.has("<<")) return;
    for (const { key, value } of node.items) {
      if (
        !isScalar(key) ||
        !key.range ||
        key.tag ||
        key.anchor ||
        typeof key.value !== "string" ||
        !slug.test(key.value) ||
        key.type === "BLOCK_LITERAL" ||
        key.type === "BLOCK_FOLDED"
      )
        continue;
      // The shared parse preserves string keys, but Home Assistant's loader
      // interprets plain booleans, null and numbers before checking slugs.
      if (
        key.type === "PLAIN" &&
        /^(?:true|false|yes|no|on|off|null|[0-9_]+|0x[0-9a-f_]+|0b[01_]+)$/.test(
          key.value,
        )
      )
        continue;
      const empty =
        isScalar(value) && !value.tag && !value.anchor && value.value === null;
      if (!(empty ? nullable.has(domain) : settings(value))) continue;
      const [start, end] = key.range;
      definitions.push({ domain, uniqueId: key.value, start, end });
    }
  }
  if (helperDomains.has(area)) collect(area, contents);
  else {
    const sections = new Map<unknown, string>();
    configurationSections(
      contents,
      (domain, node) => {
        if (helperDomains.has(domain)) sections.set(node, domain);
      },
      area,
    );
    // Helpers load config[DOMAIN] directly, so a labeled integration key
    // cannot identify a registry entry. Also avoid shared package mappings.
    if (sections.size)
      visit(contents, {
        Map(_, node, parents) {
          if (node.tag || node.anchor || node.has("<<")) return visit.SKIP;
          const domain = sections.get(node);
          if (!domain) return;
          const owner = parents.at(-1);
          if (
            isPair(owner) &&
            isScalar(owner.key) &&
            owner.key.value === domain
          )
            collect(domain, node);
          return visit.SKIP;
        },
      });
  }
  return definitions;
}
