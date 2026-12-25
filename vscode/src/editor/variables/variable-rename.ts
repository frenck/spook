import { isMap, isScalar, parseDocument, visit } from "yaml";

import { t } from "../../i18n.ts";
import {
  checkSectionEdit,
  type ConfigurationDocument,
  documentSections,
} from "../configuration/sections.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import { scanTemplateNames } from "../templates/template-names.ts";
import { returnedVariables } from "./response-variable.ts";
import {
  type Binding,
  variableAt,
  variableBindings,
} from "./variable-references.ts";

const reserved =
  /^(?:this|trigger|wait|repeat|context|loop|caller|self|super|varargs|kwargs|and|or|not|is|in|if|else|for|as|import|from|true|false|none|null|yes|no|on|off)$/i;

function checkReferences(text: string, binding: Binding, newName: string) {
  const doc = parseDocument(text, { stringKeys: true, prettyErrors: false });
  if (!isMap(doc.contents) || doc.warnings.length)
    throw new Error(t("Resolve YAML warnings before renaming."));
  const known = new Set(binding.references.map((span) => span.start));
  const names = new Set([binding.name, newName]);
  function uncertain(): never {
    throw new Error(
      t(
        "A reference may resolve differently after this rename. Review the document and rename manually.",
      ),
    );
  }
  for (const entry of returnedVariables(doc.contents)) {
    if (names.has(entry.name) && !known.has(entry.start)) uncertain();
  }
  if (doc.contents.has("blueprint")) uncertain();
  visit(doc, {
    Alias: uncertain,
    Pair(_, pair) {
      if (!isScalar(pair.key)) uncertain();
      if (
        pair.key.value === "response_variable" &&
        isScalar(pair.value) &&
        /\{[{%]/.test(String(pair.value.value))
      )
        uncertain();
      if (
        ["variables", "trigger_variables", "fields"].includes(
          String(pair.key.value),
        ) &&
        isMap(pair.value) &&
        pair.value.items.some(
          ({ key }) => isScalar(key) && /\{[{%]/.test(String(key.value)),
        )
      )
        uncertain();
    },
    Scalar(_, node) {
      const value = node.value;
      if (typeof value !== "string" || !node.range || !/\{[{%]/.test(value))
        return;
      const [base, end] = node.range;
      const reads = scanTemplateNames(text.slice(base, end), true);
      if (!reads) {
        // Escaped YAML and local Jinja bindings can hide a use from navigation.
        for (const [word] of value.matchAll(
          /[_\p{ID_Start}][_\p{ID_Continue}]*/gu,
        ))
          if (names.has(word)) uncertain();
        return;
      }
      for (const read of reads)
        if (names.has(read.name) && !known.has(base + read.start)) uncertain();
    },
  });
}

export function planVariableRename(
  text: string,
  kind: DocumentKind,
  offset: number,
  newName: string,
) {
  const bindings = variableBindings(text, kind);
  const binding = variableAt(bindings, offset)?.binding;
  if (!binding) throw new Error(t("Place the cursor on a local variable."));
  if (binding.scriptField)
    throw new Error(
      t("Script fields are inputs that other automations and scripts may use."),
    );
  if (newName === binding.name) return [];
  if (
    !/^[_\p{ID_Start}][_\p{ID_Continue}]*$/u.test(newName) ||
    reserved.test(newName) ||
    reserved.test(binding.name)
  )
    throw new Error(
      t(
        "Choose a variable name that is a valid identifier and is not reserved.",
      ),
    );
  if (
    bindings.some((other) => other !== binding && other.name === binding.name)
  )
    throw new Error(
      t(
        "This name is assigned more than once. Review the assignments before renaming.",
      ),
    );
  if (bindings.some((other) => other.name === newName))
    throw new Error(t("This name is already in use."));
  checkReferences(text, binding, newName);
  return [binding.definition, ...binding.references].map(({ start, end }) => {
    const source = text.slice(start, end);
    if (source === binding.name) return { start, end, text: newName };
    if (
      source === "'" + binding.name + "'" ||
      source === '"' + binding.name + '"'
    )
      return { start: start + 1, end: end - 1, text: newName };
    throw new Error(t("Rename escaped or multiline variable names manually."));
  });
}

export function planConfigurationRename(
  source: ConfigurationDocument,
  domain: string | undefined,
  offset: number,
  newName: string,
) {
  const section = documentSections(source, domain).find(
    ({ start, end }) => start <= offset && offset <= end,
  );
  if (!section) return;

  checkSectionEdit(source, section);
  return planVariableRename(
    section.text,
    section.kind,
    offset - section.start,
    newName,
  ).map(({ start, end, text }) => ({
    start: section.start + start,
    end: section.start + end,
    text,
  }));
}
