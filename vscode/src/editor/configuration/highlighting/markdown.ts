import { isMap, isScalar, type Scalar, type YAMLMap } from "yaml";
import { actionSteps } from "../../automations/automation-rows.ts";
import {
  documentSections,
  sectionMapping,
  type ConfigurationDocument,
} from "../sections.ts";
import { markdownTemplates } from "../../dashboards/markdown-templates.ts";

const actionFields = new Map([
  ["persistent_notification.create", "message"],
  ["notify.persistent_notification", "message"],
  ["todo.add_item", "description"],
  ["todo.update_item", "description"],
]);

// Identify Markdown by schema, never by a key such as "content" alone.
export function markdownFields(
  root: unknown,
  doc: ConfigurationDocument,
  domain?: string,
) {
  if (isMap(root) && root.has("views")) return markdownTemplates(root);
  const blueprint = isMap(root) ? root.get("blueprint", true) : undefined;
  const fields = new Set<Scalar>();
  function mark(map: YAMLMap, key: string) {
    const field = map.get(key, true);
    if (
      isScalar(field) &&
      !field.tag &&
      !field.anchor &&
      typeof field.value === "string"
    )
      fields.add(field);
  }
  function descriptions(map: YAMLMap, depth: number) {
    mark(map, "description");
    const input = map.get("input", true);
    if (!depth || !isMap(input) || input.tag || input.anchor) return;
    for (const { value } of input.items)
      if (isMap(value) && !value.tag && !value.anchor)
        descriptions(value, depth - 1);
  }
  if (isMap(blueprint) && !blueprint.tag && !blueprint.anchor)
    descriptions(blueprint, 2);

  // Managed documents and blueprint bodies are single scripts or automations.
  // Local files may instead contain multiple named scripts or whole packages.
  if (!domain && isMap(root)) {
    if (root.has("sequence")) domain = "script";
    else if (root.has("actions") || root.has("action")) domain = "automation";
  }
  for (const section of documentSections(doc, domain)) {
    const map = sectionMapping(section);
    if (!map || map.has("<<")) continue;
    if (section.kind === "script") {
      mark(map, "description");
      const inputs = map.get("fields", true);
      if (isMap(inputs) && !inputs.anchor && !inputs.tag)
        for (const { value } of inputs.items)
          if (isMap(value) && !value.tag && !value.anchor)
            mark(value, "description");
    }
    for (const step of actionSteps(map)) {
      if (
        step.tag ||
        step.anchor ||
        step.has("<<") ||
        (step.has("action") && step.has("service"))
      )
        continue;
      const name = step.get("action", true) ?? step.get("service", true);
      if (
        !isScalar(name) ||
        name.tag ||
        name.anchor ||
        typeof name.value !== "string"
      )
        continue;
      const field = actionFields.get(name.value);
      if (!field) continue;
      for (const key of ["data", "data_template"]) {
        const data = step.get(key, true);
        if (isMap(data) && !data.tag && !data.anchor) mark(data, field);
      }
    }
  }
  return fields;
}

export const markdownTypes = [
  "spookHeading",
  "spookBold",
  "spookItalic",
  "spookCode",
  "spookLink",
] as const;

// Work in source coordinates. Each match stays on one physical line and
// fences end at the scalar boundary even when the closing fence is missing.
export function* markdownTokens(source: string, base: number) {
  const inline =
    /\\.|(`[^`]+`)|(\[[^\[\]]+\]\([^()]*\))|(\*\*(?=\S)[^*]+?\*\*|(?<!\w)__(?=\S)[^_]+?__(?!\w))|(\*(?=\S)[^*]+?\*|(?<!\w)_(?=\S)[^_]+?_(?!\w))/g;
  let fence: string | undefined;
  for (const line of source.matchAll(/[^\r\n]+/g)) {
    const value = line[0].trimStart();
    const start = base + line.index + line[0].length - value.length;
    if (!value) continue;
    const marker = /^(`{3,}|~{3,})/.exec(value)?.[0];
    if (fence || marker) {
      if (!fence) fence = marker;
      else if (marker?.startsWith(fence) && !value.slice(marker.length).trim())
        fence = undefined;
      yield { start, length: value.length, type: "spookCode" as const };
    } else if (/^#{1,6}(?:\s|$)/.test(value)) {
      yield { start, length: value.length, type: "spookHeading" as const };
    } else {
      for (const part of value.matchAll(inline)) {
        const type = part[1]
          ? "spookCode"
          : part[2]
            ? "spookLink"
            : part[3]
              ? "spookBold"
              : part[4]
                ? "spookItalic"
                : undefined;
        if (type)
          yield {
            start: start + part.index,
            length: part[0].length,
            type,
          } as const;
      }
    }
  }
}
