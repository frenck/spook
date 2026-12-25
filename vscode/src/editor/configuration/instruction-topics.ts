import { isNode, isScalar } from "yaml";

import { integrationMaps, sectionDomain } from "./package-scope.ts";
import { blueprintDomain } from "./paths.ts";
import { type ConfigurationDocument, configurationYaml } from "./sections.ts";
import type { ConfigurationSource } from "./workspace.ts";

type Topic = "automation" | "script" | "template" | "scene";

function supported(name?: string): name is Topic {
  return (
    name === "automation" ||
    name === "script" ||
    name === "template" ||
    name === "scene"
  );
}

// Build spans once per index refresh. Cursor moves only search numbers, never
// parse text, resolve includes or send document data to a context key.
export function instructionTopics(
  doc: ConfigurationDocument,
  { data, path }: Pick<ConfigurationSource, "data" | "path">,
) {
  const area = data.area(path);
  const domain = data.domain(path);
  if (blueprintDomain(path)) return () => "blueprint";
  if (area === "dashboard") return () => "dashboard";
  if (supported(domain)) return () => domain;
  if (area === "scene" || area === "scene:named") return () => "scene";
  if (!area || !["root", "package", "packages", "homeassistant"].includes(area))
    return () => "";
  const yaml = configurationYaml(doc);
  const regions: { start: number; end: number; topic: Topic }[] = [];
  if (!yaml.errors.length) {
    for (const map of integrationMaps(yaml.contents, area)) {
      for (const { key, value } of map.items) {
        if (
          !isScalar(key) ||
          key.tag ||
          typeof key.value !== "string" ||
          !key.range ||
          !isNode(value) ||
          !value.range
        )
          continue;
        const name = sectionDomain(key.value);
        if (supported(name))
          regions.push({
            start: key.range[0],
            end: value.range[2],
            topic: name,
          });
      }
    }
    // Inline packages can appear before or after their parent's own flows.
    regions.sort((a, b) => a.start - b.start);
  }
  return (offset: number) => {
    let low = 0,
      high = regions.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (regions[mid].start <= offset) low = mid + 1;
      else high = mid;
    }
    const region = regions[low - 1];
    return region && offset < region.end
      ? "packages " + region.topic
      : "packages";
  };
}
