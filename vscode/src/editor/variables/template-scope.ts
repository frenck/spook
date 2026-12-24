import { t } from "../../i18n.ts";
import { templateFlowAt } from "../configuration/template-flows.ts";
import type { ConfigurationDocument } from "../configuration/sections.ts";
import { templateEntityScope } from "./template-entities.ts";
import type { CompletionSource } from "../completion/source.ts";
import { variablesAt, type Variable } from "./variable-scope.ts";
import { jinjaPosition } from "../templates/template-position.ts";

export function visibleVariables(
  source: CompletionSource,
  offset: number,
): Variable[] {
  if (source.templateEntity) return source.templateEntity.variables;
  if (source.samples)
    return Object.keys(source.samples).map((name) => ({
      name,
      detail: t("Sample value"),
    }));
  if (!source.kind) return [];
  const variables = variablesAt(source.text, offset, source.kind);
  // Only the entity renderer supplies "this" in a template block.
  return source.templateFlow
    ? variables.filter((v) => v.name !== "this" || v.definition)
    : variables;
}

export function templateBinding(source: CompletionSource, offset: number) {
  if (!source.templateEntity && !source.templateFlow) return;
  const pos = jinjaPosition(source.text, offset);
  if (!pos || pos.path || pos.quote || pos.method || pos.kind !== "function")
    return;
  const name = source.text.slice(pos.start, pos.end);
  if (!pos.locals?.has(name))
    return visibleVariables(source, pos.start).find((v) => v.name === name);
}

export function templateSource(
  doc: ConfigurationDocument,
  area: string | undefined,
  offset: number,
) {
  const flow = templateFlowAt(doc, area, offset);
  if (flow) return { ...flow, templateFlow: true };
  return {
    text: doc.getText(),
    start: 0,
    templateEntity: templateEntityScope(doc, area, offset),
  };
}
