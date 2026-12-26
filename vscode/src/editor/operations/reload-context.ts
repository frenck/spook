import { isAlias, isMap, isNode, isScalar } from "yaml";

import {
  catalogDomain,
  platformDomains,
} from "../configuration/authoring/integration-scopes.ts";
import type { Project } from "../configuration/project.ts";
import { readTags, referenceTags } from "../configuration/tags.ts";
import { parseYaml } from "../yaml/parse.ts";

export const containers = new Set([
  "root",
  "package",
  "packages",
  "homeassistant",
  "frontend",
]);
const customize = new Set(["customize", "customize_domain", "customize_glob"]);

// Only descend through configuration containers. An integration can reuse
// any of these names in its own data without changing the reload target.
function at(node: unknown, area: string, offset: number): string[] {
  if (!isMap(node) || node.tag || node.anchor || node.has("<<")) return [];
  for (const { key, value } of node.items) {
    if (
      !isScalar(key) ||
      !key.range ||
      key.tag ||
      key.anchor ||
      typeof key.value !== "string" ||
      !isNode(value) ||
      !value.range ||
      offset < key.range[0] ||
      offset >= value.range[1]
    )
      continue;
    if (isAlias(value) || value.anchor) return [];
    const name = key.value.split(" ")[0];
    if (area === "packages") return at(value, "package", offset);
    if (area === "homeassistant") {
      if (name === "packages") return at(value, "packages", offset);
      return [customize.has(name) ? "customize" : "homeassistant"];
    }
    if (area === "frontend") return name === "themes" ? ["themes"] : [];
    if (name === "frontend" || name === "homeassistant") {
      if (offset < value.range[0])
        return name === "homeassistant" ? [name] : [];
      return at(value, name, offset);
    }
    if (
      /^[a-z][a-z0-9_]*$/.test(name) &&
      name !== "themes" &&
      !customize.has(name)
    )
      return [name];
  }
  return [];
}

export async function reloadDomains(
  data: Project,
  path: string,
  offset: number,
  text?: string,
): Promise<string[]> {
  if (
    data.limited ||
    !data.links.has(path) ||
    !Number.isInteger(offset) ||
    offset < 0 ||
    (text !== undefined && (offset > text.length || text.length > 1_000_000))
  )
    return [];
  const parents = data.parents(path);
  if (parents.some(({ link }) => link.problem)) return [];
  let area = data.area(path);
  const section = area?.split(":")[0];
  if (!section || catalogDomain(section) || platformDomains.has(section)) {
    // The static schema catalog identifies a YAML shape. For a reload, still
    // verify the exact include in its parent against the current source.
    if (parents.length !== 1) return [];
    const parent = parents[0];
    area = data.area(parent.path);
    if (!area || !containers.has(area)) return [];
    path = parent.path;
    offset = parent.link.start;
    // Without the text there is nothing to suggest.
    text = await data.readSource(path).catch(() => undefined);
    // A changed parent can now have an unrelated key at the old offset.
    if (
      !text ||
      text.length > 1_000_000 ||
      !readTags(text, offset).includes.some(
        (link) =>
          link.start === offset &&
          link.tag === parent.link.tag &&
          link.path === parent.link.path,
      )
    )
      return [];
  }
  if (!area || area === "dashboard" || area === "sentences") return [];
  if (!containers.has(area)) {
    const domain = area.split(":")[0];
    if (containers.has(domain)) return [];
    return [customize.has(domain) ? "customize" : domain];
  }
  text ??= await data.readSource(path).catch(() => undefined);
  if (!text || text.length > 1_000_000 || offset > text.length) return [];
  const doc = parseYaml(text, { customTags: referenceTags });
  if (doc.errors.length || doc.warnings.length) return [];
  return at(doc.contents, area, offset);
}
