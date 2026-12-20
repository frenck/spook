import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";
import { rows } from "../../completion/action-position.ts";
import { configurationSections } from "../../configuration/authoring/domains.ts";
import {
  configurationYaml,
  type ConfigurationDocument,
} from "../../configuration/sections.ts";
import { literalId } from "./literal-id.ts";

type Definition = {
  domain: string;
  uniqueId: string;
  start: number;
  end: number;
};

function automation(row: YAMLMap) {
  if (
    row.tag ||
    row.anchor ||
    row.has("<<") ||
    row.items.some(({ key }) => !isScalar(key) || key.tag || key.anchor)
  )
    return false;
  const blueprint = row.get("use_blueprint", true);
  if (blueprint)
    return (
      isMap(blueprint) &&
      !blueprint.tag &&
      !blueprint.anchor &&
      blueprint.has("path")
    );
  return (
    row.has("trigger") !== row.has("triggers") &&
    row.has("action") !== row.has("actions")
  );
}

export function automationDefinitions(
  doc: ConfigurationDocument,
  area: string | undefined,
  path: string,
): Definition[] {
  if (!area || /(?:^|\/)secrets\.ya?ml$/i.test(path)) return [];
  const { contents, errors } = configurationYaml(doc);
  if (errors.length || contents?.anchor || contents?.tag) return [];
  const text = doc.getText();
  const result: Definition[] = [];
  // Only top-level automation rows own registry IDs. Triggers and action
  // payloads can also have an id but never identify the automation.
  function collect(node: unknown) {
    if (isSeq(node) && (node.tag || node.anchor)) return;
    for (const row of rows(node)) {
      if (!automation(row)) continue;
      const id = literalId(row.get("id", true), text, "automation");
      if (id) result.push({ domain: "automation", ...id });
    }
  }
  if (area === "automation") collect(contents);
  else
    configurationSections(
      contents,
      () => {},
      area,
      (domain, node) => {
        if (domain === "automation") collect(node);
      },
    );
  return result;
}
