import { DiagnosticSeverity, type TextDocument, workspace } from "vscode";

import { checkBlueprint } from "../blueprints/instance.ts";
import {
  configurationYaml,
  type ValidationSection,
} from "../configuration/sections.ts";
import type { Entity } from "../home/entities.ts";
import type { HomeData } from "../home/home-data.ts";
import { scriptInputProblems } from "../scripts/input-check.ts";
import { type Missing, sayMissing } from "../targets/ignore/missing.ts";
import { callProblems } from "../templates/calls/problems.ts";
import { checkActions } from "../validation/action-issues.ts";
import { checkCapabilities } from "../validation/capabilities/check.ts";
import {
  configurationInputProblems,
  inputProblems,
  schemasFor,
} from "../validation/input-problems.ts";
import { lastAnswers } from "../validation/last-answers.ts";
import { isFieldError, type Problem } from "./diagnostics.ts";
import { problemDiagnostic } from "./problem-diagnostic.ts";

export function checksNamesAndFields() {
  return workspace.getConfiguration("spook.checks").get("namesAndFields", true);
}

// What the home says about the names, fields and values in a document.
export async function liveDiagnostics(
  doc: TextDocument,
  home: HomeData,
  source: ValidationSection | ValidationSection[],
  cancelled: () => boolean,
  observe?: (entities: Entity[]) => void,
) {
  if (!checksNamesAndFields()) {
    observe?.([]);
    return [];
  }

  const data = lastAnswers(home);
  const schema = schemasFor(data);
  const local = Array.isArray(source);
  let watched: Entity[] = [];
  const sections = local ? source : [source];
  const [blueprint, values, actions, support, calls, scripts] =
    await Promise.all([
      local || source.kind === "dashboard"
        ? []
        : checkBlueprint(source.text, source.kind, data, cancelled),
      !data.supportsSchemas && !data.supportsPlatforms
        ? []
        : local
          ? configurationInputProblems(source, schema, cancelled)
          : inputProblems(
              source.text,
              schema,
              cancelled,
              undefined,
              configurationYaml(doc),
            ),
      checkActions(sections, data, cancelled),
      // A check without an answer from the home finds nothing. The other checks
      // still count.
      checkCapabilities(sections, data, cancelled, (entities) => {
        watched = entities;
      }).catch(() => []),
      callProblems(sections, data, cancelled).catch(() => []),
      scriptInputProblems(sections, data, cancelled).catch(() => []),
    ]);
  if (cancelled()) return [];
  observe?.(watched);
  const reported = new Set(values.map((issue) => issue.start));
  const additional = support.filter((issue) => !reported.has(issue.start));
  const diagnostic = diagnosticsFor(doc);
  return [
    ...blueprint,
    ...values,
    ...actions,
    ...additional,
    ...calls,
    ...scripts.filter((issue) => !reported.has(issue.start)),
  ].map((issue) => diagnostic(issue, severityOf(issue)));
}

function severityOf({ code }: Problem) {
  if (code === "script.removed_input") return DiagnosticSeverity.Information;
  return isFieldError(code) || code?.startsWith("template.call.")
    ? DiagnosticSeverity.Error
    : DiagnosticSeverity.Warning;
}

export function diagnosticsFor(doc: TextDocument) {
  return (
    { gone, ...problem }: Problem & { gone?: Missing },
    severity: DiagnosticSeverity,
  ) => {
    const item = problemDiagnostic(doc, problem, severity);
    if (gone) sayMissing(item, gone);
    if (!problem.code && severity === DiagnosticSeverity.Warning)
      item.code = "input.value";
    return item;
  };
}
