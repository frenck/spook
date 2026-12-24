import type { ConfigurationSource } from "./workspace.ts";
import type { Shape } from "../yaml/mistakes/fits.ts";
import { yamlMistakes } from "../yaml/mistakes/mistakes.ts";
import { flowContext } from "./package-scope.ts";
import {
  cachedAnalysis,
  configurationYaml,
  type ConfigurationDocument,
} from "./sections.ts";

// What a whole file is, by the place it has in the configuration.
const shapes: Record<string, Shape> = {
  root: "configuration",
  package: "package",
  packages: "packages",
  automation: "automations",
  script: "scripts",
  "script:named": "script",
  scene: "scenes",
  template: "templates",
  dashboard: "dashboard",
};

const mistakes = cachedAnalysis((doc, shape) =>
  yamlMistakes(
    doc.getText(),
    shape as Shape | undefined,
    configurationYaml(doc),
  ),
);

export function fileMistakes(
  doc: ConfigurationDocument,
  source: Pick<ConfigurationSource, "data" | "path">,
) {
  const place = source.data.area(source.path) ?? flowContext(source) ?? "";
  const shape = Object.hasOwn(shapes, place) ? shapes[place] : undefined;
  return mistakes(doc, shape);
}
