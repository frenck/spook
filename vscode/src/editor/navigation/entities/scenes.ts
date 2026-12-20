import { isScalar, isSeq } from "yaml";
import { literalId } from "./literal-id.ts";
import { rows } from "../../completion/action-position.ts";
import { configurationSections } from "../../configuration/authoring/domains.ts";
import {
  configurationYaml,
  type ConfigurationDocument,
} from "../../configuration/sections.ts";

const scopes = new Set([
  "root",
  "package",
  "packages",
  "homeassistant",
  "scene",
]);

type Definition = {
  domain: string;
  uniqueId: string;
  start: number;
  end: number;
};

export function sceneDefinitions(
  doc: ConfigurationDocument,
  area: string | undefined,
  path: string,
): Definition[] {
  if (!area || !scopes.has(area) || /(?:^|\/)secrets\.ya?ml$/i.test(path))
    return [];
  const { contents, errors } = configurationYaml(doc);
  if (errors.length) return [];
  const text = doc.getText();
  const result: Definition[] = [];
  function collect(node: unknown, wrapped = false) {
    if (isSeq(node) && (node.tag || node.anchor)) return;
    for (const row of rows(node)) {
      if (
        row.tag ||
        row.anchor ||
        row.has("<<") ||
        row.items.some(({ key }) => !isScalar(key) || key.tag || key.anchor)
      )
        continue;
      if (row.has("platform")) {
        const platform = row.get("platform", true);
        if (
          !wrapped &&
          isScalar(platform) &&
          !platform.tag &&
          platform.value === "homeassistant"
        )
          collect(row.get("states", true), true);
        continue;
      }
      const id = literalId(row.get("id", true), text, "scene");
      if (id) result.push({ domain: "scene", ...id });
    }
  }
  // An included scene still needs an explicit ID. Neither its name nor
  // the filename supplied by a named directory identifies a registry row.
  if (area === "scene") collect(contents);
  else
    configurationSections(
      contents,
      (domain, node) => {
        if (domain === "scene") collect(node);
      },
      area,
    );
  return result;
}
