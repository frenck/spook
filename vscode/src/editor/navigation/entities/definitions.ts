import type { ConfigurationDocument } from "../../configuration/sections.ts";
import { automationDefinitions } from "./automations.ts";
import { templateDefinitions } from "./templates.ts";
import { helperDefinitions, helperDomains } from "./helpers.ts";
import { sceneDefinitions } from "./scenes.ts";

const roots = new Set(["root", "package", "packages", "homeassistant"]);
export function entityDefinitions(
  doc: ConfigurationDocument,
  area: string | undefined,
  path: string,
) {
  if (!area) return [];
  const root = roots.has(area);
  const text = doc.getText();
  // All readers share the same cached YAML parse for this file.
  return [
    ...((root || area === "template") && text.includes("unique_id")
      ? templateDefinitions(doc, area).map((row) => ({
          ...row,
          platform: "template",
        }))
      : []),
    ...(root || helperDomains.has(area.split(":")[0])
      ? helperDefinitions(doc, area, path).map((row) => ({
          ...row,
          platform: row.domain,
        }))
      : []),
    ...((root || area === "automation") && text.includes("id")
      ? automationDefinitions(doc, area, path).map((row) => ({
          ...row,
          platform: "automation",
        }))
      : []),
    ...(root || area === "scene"
      ? sceneDefinitions(doc, area, path).map((row) => ({
          ...row,
          platform: "homeassistant",
        }))
      : []),
  ];
}
