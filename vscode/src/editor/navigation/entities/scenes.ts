import { isScalar, isSeq, parseDocument } from "yaml";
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

function literalId(node: unknown, text: string) {
  if (
    !isScalar(node) ||
    !node.range ||
    node.tag ||
    node.anchor ||
    node.type === "BLOCK_LITERAL" ||
    node.type === "BLOCK_FOLDED"
  )
    return;
  const [start, end] = node.range;
  const raw = text.slice(start, end);
  if (/[\r\n]/.test(raw)) return;
  // Home Assistant coerces an integer ID to text. Read canonical decimal
  // digits directly so large IDs never pass through a JavaScript number.
  if (/^(?:0|-?[1-9][0-9]*)$/.test(raw)) return { uniqueId: raw, start, end };
  if (
    typeof node.value !== "string" ||
    !node.value.trim() ||
    /[\p{Cc}\p{Cf}]|\{[{%#]|\[\[\[/u.test(node.value)
  )
    return;
  if (node.type === "PLAIN") {
    if (/^(?:yes|no|on|off)$/i.test(raw)) return;
    if (/^[+.-]?\d/.test(raw)) {
      // YAML 1.1 also recognizes dates and sexagesimal numbers.
      const legacy = parseDocument(raw, { version: "1.1", logLevel: "error" });
      if (
        legacy.errors.length ||
        !isScalar(legacy.contents) ||
        legacy.contents.value !== node.value
      )
        return;
    }
  }
  return { uniqueId: node.value, start, end };
}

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
      const id = literalId(row.get("id", true), text);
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
