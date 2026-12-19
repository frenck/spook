import { isMap, isScalar, parseDocument, visit } from "yaml";
import { placeholders } from "../configuration/tags.ts";
import { sections } from "../configuration/sections.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import type { HoverCard } from "../completion/hover-card.ts";
import { returnedVariables } from "./response-variable.ts";
import { templateNames } from "../templates/template-names.ts";
import { variableDeclarations, variablesIn } from "./variable-scope.ts";

type Span = { start: number; end: number };

export type Binding = {
  name: string;
  detail: string;
  definition: Span;
  references: Span[];
  description?: string;
  fieldType?: string;
};

export function variableBindings(
  text: string,
  kind: DocumentKind,
  configuration = false,
): Binding[] {
  if (kind === "dashboard") return [];
  const {
    contents: root,
    errors,
    warnings,
  } = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    customTags: configuration ? placeholders : undefined,
  });
  if (configuration && warnings.length) return [];
  if (errors.length || !isMap(root) || root.has("use_blueprint")) return [];
  // A name can be assigned more than once, even in a single sequence.
  const bindings = new Map<number, Binding>();
  const fields = kind === "script" && root.get("fields", true);
  for (const { name, detail, definition } of variableDeclarations(root, kind)) {
    const binding: Binding = { name, detail, definition, references: [] };
    bindings.set(definition.start, binding);
  }
  if (isMap(fields))
    for (const { key, value: field } of fields.items) {
      if (!isScalar(key) || !key.range) continue;
      const binding = bindings.get(key.range[0]);
      if (!binding) continue;
      if (!isMap(field)) continue;
      const description = field.get("description");
      if (typeof description === "string") binding.description = description;
      const selector = field.get("selector", true);
      const type = isMap(selector) && selector.items[0]?.key;
      binding.fieldType = [
        field.get("required") === true ? "Required" : "Optional",
        isScalar(type) && typeof type.value === "string" && type.value,
      ]
        .filter(Boolean)
        .join(" · ");
    }
  if (!bindings.size) return [];
  for (const { name, start, end } of returnedVariables(root)) {
    const definition = variablesIn(root, start, kind).find(
      (v) => v.name === name,
    )?.definition;
    if (definition)
      bindings.get(definition.start)?.references.push({ start, end });
  }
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
      const scope = new Map(
        variablesIn(root, base, kind).map((v) => [v.name, v.definition]),
      );
      for (const { name, start, end } of names) {
        const definition = scope.get(name);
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
export function configurationVariables(text: string, domain?: string) {
  const items = sections(text, domain);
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
      bindings = variableBindings(section.text, section.kind, true).map(
        (binding) => ({
          ...binding,
          definition: absolute(binding.definition),
          references: binding.references.map(absolute),
        }),
      );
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
    location:
      "Line " +
      line +
      " · " +
      count +
      (count === 1 ? " reference" : " references"),
  };
}
