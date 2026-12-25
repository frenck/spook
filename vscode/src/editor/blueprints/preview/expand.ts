import { isAlias, isPair, isScalar, parseDocument, visit } from "yaml";

import { t } from "../../../i18n.ts";
import { mapping } from "../../../protocol/values.ts";
import { yamlText } from "../../yaml/write.ts";
import { type BlueprintKind, inputsOf } from "../catalog.ts";
import { resolvedInputs } from "../visibility.ts";

class PreviewError extends Error {}

const tooLarge = t("This blueprint is too large or deeply nested to preview.");
const unsupported = t(
  "Preview supports only plain YAML and !input values in the blueprint body.",
);
const invalid = t("Check the YAML for syntax errors or duplicate keys.");

function read(text: string, definition: boolean, local: boolean) {
  if (text.length > 256_000) throw new PreviewError(tooLarge);
  const doc = parseDocument(text, {
    // Home Assistant loads files with PyYAML. Managed drafts go through
    // parseDraft and the JSON transport instead.
    schema: local ? "yaml-1.1" : "core",
    stringKeys: true,
    resolveKnownTags: false,
    prettyErrors: false,
    // Preserve references separately from strings, even quoted "!input …".
    customTags: (tags) => [
      ...tags.filter(
        (tag) =>
          typeof tag !== "string" &&
          !["binary", "merge", "omap", "pairs", "set"].includes(
            tag.tag.replace("tag:yaml.org,2002:", ""),
          ),
      ),
      { tag: "!input", resolve: (name: string) => Symbol(name) },
    ],
  });
  if (doc.errors.length) throw new PreviewError(invalid);
  if (doc.warnings.length) throw new PreviewError(unsupported);
  let count = 0;
  visit(doc, {
    Node(key, node, parents) {
      if (++count > 20_000 || parents.length > 64)
        throw new PreviewError(tooLarge);
      if (isAlias(node) || node.anchor !== undefined)
        throw new PreviewError(unsupported);
      if (node.tag) {
        const owner = parents[2];
        if (
          !definition ||
          key === "key" ||
          node.tag !== "!input" ||
          !isScalar(node) ||
          !isPair(owner) ||
          !isScalar(owner.key) ||
          owner.key.value === "blueprint"
        )
          throw new PreviewError(unsupported);
      }
      if (!isScalar(node)) return;
      if (node.value instanceof Date) throw new PreviewError(unsupported);
      // PyYAML treats single-letter y/n, invalid octals, a time that starts
      // with a zero, and exponents without a decimal point and signed exponent
      // as strings.
      if (local && node.type === "PLAIN" && !node.tag && node.source) {
        const raw = node.source;
        if (
          /^[yYnN]$|^[-+]?0[0-9_]*[89][0-9_]*$/.test(raw) ||
          /^[-+]?0[0-9_]*(?::[0-5]?[0-9])+$/.test(raw) ||
          (node.format === "EXP" && !/\..*[eE][-+]/.test(raw))
        )
          node.value = raw;
      }
      const value = node.value;
      if (
        key === "key" &&
        (typeof value !== "string" ||
          ["<<", "__proto__", "constructor", "prototype"].includes(value))
      )
        throw new PreviewError(unsupported);
      if (
        typeof value === "number" &&
        (!Number.isFinite(value) ||
          (Number.isInteger(value) && !Number.isSafeInteger(value)))
      )
        throw new PreviewError(
          t("Quote numbers outside the JSON number range."),
        );
    },
  });
  const result: unknown = doc.toJS({ maxAliasCount: 0 });
  if (!mapping(result)) throw new PreviewError(t("Expected a YAML mapping."));
  return result;
}

function substitute(
  body: Record<string, unknown>,
  values: Map<string, unknown>,
) {
  // A small definition can repeat a large input many times. Charge each
  // occurrence before emitting YAML, including the keys of nested mappings.
  let remaining = 512_000;
  function expand(value: unknown): unknown {
    if (typeof value === "symbol") {
      const name = value.description ?? "";
      if (!values.has(name))
        throw new PreviewError(
          t("The blueprint references an undeclared input."),
        );
      value = values.get(name);
    }
    remaining -= 24 + (typeof value === "string" ? value.length : 0);
    if (remaining < 0) throw new PreviewError(tooLarge);
    if (Array.isArray(value)) return value.map(expand);
    if (!mapping(value)) return value;
    return expandMapping(value);
  }
  function expandMapping(value: Record<string, unknown>) {
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      remaining -= key.length;
      result[key] = expand(child);
    }
    return result;
  }
  return expandMapping(body);
}

export function expandBlueprint(
  kind: BlueprintKind,
  definition: string,
  instance: string,
  local = false,
): { text: string } | { problem: string } {
  try {
    const { blueprint, ...body } = read(definition, true, true);
    const { use_blueprint: use, ...overrides } = read(instance, false, local);
    if (!mapping(blueprint) || blueprint.domain !== kind)
      return {
        problem: t("The blueprint domain does not match this document."),
      };
    if (!mapping(use) || typeof use.path !== "string" || !use.path.trim())
      return { problem: t("Expected a use_blueprint mapping with a path.") };
    const inputs = inputsOf(blueprint.input ?? {});
    const supplied = use.input ?? {};
    if (!inputs || !mapping(supplied))
      return {
        problem: t("Check the blueprint input definitions and values."),
      };
    const provided = new Map(Object.entries(supplied));
    for (const input of inputs)
      if (!Object.hasOwn(input, "default") && provided.get(input.id) === null)
        provided.delete(input.id);
    const values = new Map<string, unknown>();
    for (const input of resolvedInputs(inputs, provided)) {
      if (!input.hidden && provided.has(input.id))
        values.set(input.id, provided.get(input.id));
      else if (input.required)
        return { problem: t("A required blueprint input is missing.") };
      else values.set(input.id, input.default ?? null);
    }
    // Home Assistant validates every reference before applying overrides.
    const combined = { ...substitute(body, values), ...overrides };
    delete combined.blueprint;
    delete combined.use_blueprint;
    const text = yamlText(combined, { lineWidth: 0 });
    if (text.length > 512_000) return { problem: tooLarge };
    return { text };
  } catch (error) {
    return { problem: error instanceof PreviewError ? error.message : invalid };
  }
}
