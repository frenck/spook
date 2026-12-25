import { isNode } from "yaml";

import {
  cachedAnalysis,
  type ConfigurationDocument,
  configurationYaml,
} from "../sections.ts";
import { appearance } from "./appearance.ts";
import { configurationSections } from "./domains.ts";
import { helperValues } from "./helper-values.ts";
import { helpers } from "./helpers.ts";
import { scenes } from "./scenes.ts";
import { sentences } from "./sentences.ts";
import type { Analysis } from "./types.ts";

const containers = new Set([
  "root",
  "automation",
  "script",
  "template",
  "package",
  "packages",
  "homeassistant",
  "frontend",
]);

function analyze(doc: ConfigurationDocument, context?: string) {
  const results: Analysis[] = [];
  if (!context || context === "dashboard") return results;
  const [area, named] = context.split(":");
  const text = doc.getText();
  const { contents } = configurationYaml(doc);
  function collect(domain: string, node: unknown) {
    if (isNode(node) && node.tag) return;
    const section = { node, domain, text, named };
    if (domain === "sentences") results.push(sentences(section));
    else if (domain === "scene") results.push(scenes(section));
    else if (!containers.has(domain)) {
      const result =
        domain === "themes" || domain.startsWith("customize")
          ? appearance(section)
          : helpers(section);
      result.values = (offset) => helperValues(section, offset);
      results.push(result);
    }
  }
  if (containers.has(area)) configurationSections(contents, collect, area);
  else collect(area, contents);
  return results;
}

const cached = cachedAnalysis(analyze);

export function authoring(
  doc: ConfigurationDocument,
  area: string | undefined,
  path: string,
) {
  const key = area?.endsWith(":named")
    ? area.slice(0, -5) +
      path
        .split("/")
        .pop()!
        .replace(/\.ya?ml$/i, "")
    : area;
  return cached(doc, key);
}
