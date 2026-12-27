import { mayHoldSections } from "../../configuration/package-scope.ts";
import type { ConfigurationDocument } from "../../configuration/sections.ts";
import { automationDefinitions } from "./automations.ts";
import { helperDefinitions, helperDomains } from "./helpers.ts";
import type { Definition } from "./literal-id.ts";
import { sceneDefinitions } from "./scenes.ts";
import { templateDefinitions } from "./templates.ts";

function from(platform: string, definitions: Definition[]) {
  return definitions.map((definition) => ({ ...definition, platform }));
}

export function entityDefinitions(
  doc: ConfigurationDocument,
  area: string | undefined,
  path: string,
) {
  if (!area) return [];
  const root = mayHoldSections(area);
  const text = doc.getText();
  // All readers share the same cached YAML parse for this file.
  return [
    ...((root || area === "template") && text.includes("unique_id")
      ? from("template", templateDefinitions(doc, area))
      : []),
    ...(root || helperDomains.has(area.split(":")[0])
      ? helperDefinitions(doc, area, path).map((row) => ({
          ...row,
          platform: row.domain,
        }))
      : []),
    ...((root || area === "automation") && text.includes("id")
      ? from("automation", automationDefinitions(doc, area, path))
      : []),
    ...(root || area === "scene"
      ? from("homeassistant", sceneDefinitions(doc, area, path))
      : []),
  ];
}
