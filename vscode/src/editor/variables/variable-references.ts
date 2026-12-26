import { isMap, isScalar, visit } from "yaml";

import { countText, t } from "../../i18n.ts";
import { type Section, sectionYaml } from "../configuration/sections.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import type { HoverCard } from "../hover/hover-card.ts";
import { templateNames } from "../templates/template-names.ts";
import { parseYaml, type YamlDocument } from "../yaml/parse.ts";
import type { Span } from "../yaml/spans.ts";
import { returnedVariables } from "./response-variable.ts";
import { variableDeclarations, variableScopes } from "./variable-scope.ts";

export type Binding = {
  name: string;
  detail: string;
  definition: Span;
  references: Span[];
  description?: string;
  scriptField?: true;
  fieldType?: string;
};

export function variableBindings(text: string, kind: DocumentKind): Binding[] {
  return kind === "dashboard" ? [] : bindingsOf(parseYaml(text), text, kind);
}

function bindingsOf(
  { contents: root, errors }: YamlDocument,
  text: string,
  kind: DocumentKind,
): Binding[] {
  if (errors.length || !isMap(root) || root.has("use_blueprint")) return [];
  // A name can be assigned more than once, even in a single sequence.
  const bindings = new Map<number, Binding>();
  const fields = kind === "script" && root.get("fields", true);
  for (const variable of variableDeclarations(root, kind))
    bindings.set(variable.definition.start, { ...variable, references: [] });
  if (isMap(fields))
    for (const { key, value: field } of fields.items) {
      if (!isScalar(key) || !key.range) continue;
      const binding = bindings.get(key.range[0]);
      if (!binding) continue;
      binding.scriptField = true;
      if (!isMap(field)) continue;
      const description = field.get("description");
      if (typeof description === "string") binding.description = description;
      const selector = field.get("selector", true);
      const type = isMap(selector) && selector.items[0]?.key;
      binding.fieldType = [
        field.get("required") === true ? t("Required") : t("Optional"),
        isScalar(type) && typeof type.value === "string" && type.value,
      ]
        .filter(Boolean)
        .join(" · ");
    }
  if (!bindings.size) return [];
  // Its steps come per branch, and not always in the order of the text.
  const returned = [...returnedVariables(root)].sort(
    (a, b) => a.start - b.start,
  );
  const returnScopes = variableScopes(root, kind);
  for (const { name, start, end } of returned) {
    const definition = returnScopes(start)?.get(name)?.definition;
    if (definition)
      bindings.get(definition.start)?.references.push({ start, end });
  }
  const scopes = variableScopes(root, kind);
  visit(root, {
    Scalar(key, node) {
      if (
        key === "key" ||
        !node.range ||
        typeof node.value !== "string" ||
        !node.value.includes("{")
      )
        return;
      const [base, end] = node.range;
      const names = templateNames(text.slice(base, end));
      if (!names.length) return;
      // All expressions in one YAML value have the same outer scope.
      const scope = scopes(base);
      for (const { name, start, end } of names) {
        const definition = scope?.get(name)?.definition;
        if (definition)
          bindings
            .get(definition.start)
            ?.references.push({ start: base + start, end: base + end });
      }
    },
  });
  for (const binding of bindings.values())
    binding.references.sort((a, b) => a.start - b.start);
  return [...bindings.values()];
}

// Resolve only the section under the cursor. Sibling automations can declare
// the same names without sharing any bindings.
export function configurationVariables(items: readonly Section[]) {
  const cache = new Map<number, Binding[]>();
  return (offset: number) => {
    const section = items.find(
      (item) => item.start <= offset && offset <= item.end,
    );
    if (!section) return;
    let bindings = cache.get(section.start);
    if (!bindings) {
      const absolute = ({ start, end }: Span) => ({
        start: start + section.start,
        end: end + section.start,
      });
      const doc = sectionYaml(section);
      const found = doc.warnings.length
        ? []
        : bindingsOf(doc, section.text, section.kind);
      bindings = found.map((binding) => ({
        ...binding,
        definition: absolute(binding.definition),
        references: binding.references.map(absolute),
      }));
      cache.set(section.start, bindings);
    }
    return variableAt(bindings, offset);
  };
}

export function variableAt(bindings: Binding[], offset: number) {
  const covers = (span: Span) => span.start <= offset && offset <= span.end;
  for (const binding of bindings) {
    if (covers(binding.definition))
      return { binding, span: binding.definition };
    const span = binding.references.find(covers);
    if (span) return { binding, span };
  }
}

export function variableCard(binding: Binding, line: number): HoverCard {
  const count = binding.references.length;
  return {
    kind: "variable",
    title: binding.name,
    value: binding.detail,
    id: binding.fieldType,
    description: binding.description,
    location: countText(
      count,
      "Line {1} · {0} reference",
      "Line {1} · {0} references",
      line,
    ),
  };
}
