import {
  Diagnostic,
  DiagnosticSeverity,
  DiagnosticTag,
  Range,
  type TextDocument,
} from "vscode";

import { t } from "../../i18n.ts";
import { configurationTriggerIssues } from "../automations/trigger-tools.ts";
import { configurationSyntaxIssues } from "../validation/configuration-syntax.ts";
import { aliasAnalysis } from "../yaml/anchors/aliases.ts";
import { documentAnchors } from "../yaml/anchors/index.ts";
import { hasYamlExtension } from "../yaml/anchors/navigation.ts";
import { type Problem, syntaxProblem } from "../yaml/diagnostics.ts";
import { problemDiagnostic } from "../yaml/problem-diagnostic.ts";
import { authoring } from "./authoring/analysis.ts";
import { integrationProblems } from "./authoring/integration-problems.ts";
import { configurationTemplateProblems } from "./authoring/template-problems.ts";
import { fileMistakes } from "./file-mistakes.ts";
import { includeDiagnostics } from "./includes/report.ts";
import { flowContext } from "./package-scope.ts";
import { configuration } from "./paths.ts";
import { quoteProblems, quotesCode } from "./quotes/problems.ts";
import { sectionProblems } from "./section-problems.ts";
import { configurationYaml } from "./sections.ts";
import type { ConfigurationSource } from "./workspace.ts";

// The checks of a file that need no home. Quick fixes find their problem by its
// code.
function report(
  doc: TextDocument,
  problems: Problem[],
  severity: DiagnosticSeverity,
  code?: string,
) {
  return problems.map((problem) =>
    problemDiagnostic(doc, code ? { ...problem, code } : problem, severity),
  );
}

export function includeChecks(doc: TextDocument, source: ConfigurationSource) {
  const { data, path, links } = source;
  const broken = links.flatMap(({ start, end, problem }) =>
    problem ? [{ start, end, message: problem }] : [],
  );
  const withoutPath = data.missingPaths(path).map((place) => ({
    ...place,
    message: t("Enter a path after this include tag."),
  }));
  const withoutKey = data.missingSecretKeys(path).map((place) => ({
    ...place,
    message: t("Enter a key after !secret."),
  }));

  const items = [
    ...report(doc, broken, DiagnosticSeverity.Warning),
    ...report(
      doc,
      withoutPath,
      DiagnosticSeverity.Error,
      "include.missing-path",
    ),
    ...report(doc, withoutKey, DiagnosticSeverity.Error, "secret.missing-key"),
    ...includeDiagnostics(doc, source),
  ];
  if (data.limited && path === configuration)
    items.push(
      new Diagnostic(
        new Range(0, 0, 0, 1),
        t("Spook reached the include scan limit. Some files were not checked."),
        DiagnosticSeverity.Information,
      ),
    );
  return items;
}

export function syntaxChecks(doc: TextDocument, source: ConfigurationSource) {
  const text = doc.getText();
  const mistakes = fileMistakes(doc, source).map((mistake) =>
    syntaxProblem(text, mistake),
  );
  return report(doc, mistakes, DiagnosticSeverity.Error);
}

export function anchorChecks(doc: TextDocument) {
  if (!/[&*]/.test(doc.getText())) return [];

  const { anchors, problems } = documentAnchors(doc);
  const { issues } = aliasAnalysis(configurationYaml(doc));
  // Red Hat reports the ones nothing uses as well.
  const unused = hasYamlExtension(doc)
    ? []
    : anchors
        .filter(({ uses }) => !uses.length)
        .map(({ name, start, end }) => ({
          // With the & in front of it.
          start: start - 1,
          end,
          message: t("Nothing in this file uses &{0}.", name),
        }));

  const hints = report(doc, unused, DiagnosticSeverity.Hint, "anchor.unused");
  for (const hint of hints) hint.tags = [DiagnosticTag.Unnecessary];
  return [
    ...report(doc, [...problems, ...issues], DiagnosticSeverity.Error),
    ...hints,
  ];
}

// What is in the file, by its place in the configuration.
export function contentChecks(doc: TextDocument, source: ConfigurationSource) {
  const { Error: error, Warning: warning } = DiagnosticSeverity;
  const area = source.data.area(source.path);
  const domain = flowContext(source);
  const { contents } = configurationYaml(doc);

  const templates = configurationTemplateProblems(
    contents,
    area ?? source.data.domain(source.path),
  );
  const integrations = area ? integrationProblems(contents, area) : [];
  const values = authoring(doc, area, source.path).flatMap(
    ({ issues }) => issues,
  );
  const quotes = quoteProblems(doc, area, domain);

  return [
    ...report(doc, templates, error, "template.configuration"),
    ...report(doc, integrations, warning, "configuration.integration"),
    ...report(doc, values, warning),
    ...sectionProblems(doc, domain).map((problem) =>
      problemDiagnostic(doc, problem, problem.warning ? warning : error),
    ),
    ...report(doc, quotes, warning, quotesCode),
    ...configurationTriggerIssues(doc, domain),
    ...configurationSyntaxIssues(doc, domain),
  ];
}
