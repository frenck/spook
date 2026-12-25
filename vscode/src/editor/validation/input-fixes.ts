import {
  CodeAction,
  type CodeActionContext,
  CodeActionKind,
  CodeActionTriggerKind,
  type Diagnostic,
  languages,
  type Range,
  SnippetString,
  SnippetTextEdit,
  type TextDocument,
  WorkspaceEdit,
} from "vscode";

import { t } from "../../i18n.ts";
import type { BlueprintKind } from "../blueprints/catalog.ts";
import { instanceCatalog } from "../blueprints/instance.ts";
import { blueprintIssues } from "../blueprints/issues.ts";
import {
  type CompletionSource,
  type ResolveSource,
  yamlSelector,
} from "../completion/source.ts";
import { selectorProblems } from "../configuration/blueprints/selector-problems.ts";
import {
  sectionEditable,
  type ValidationSection,
} from "../configuration/sections.ts";
import { display } from "../explore/inspection/attributes.ts";
import type { HomeData } from "../home/home-data.ts";
import {
  localScriptInputProblems,
  scriptInputProblems,
} from "../scripts/input-check.ts";
import { scriptInputEdit } from "../scripts/input-edit.ts";
import { callProblems } from "../templates/calls/problems.ts";
import { rangeOf } from "../yaml/ranges.ts";
import type { Span } from "../yaml/spans.ts";
import { checkActions, responseEdit } from "./action-issues.ts";
import { checkCapabilities } from "./capabilities/check.ts";
import { durationProblems } from "./duration.ts";
import {
  configurationInputProblems,
  inputProblems,
  schemasFor,
} from "./input-problems.ts";
import { requiredInputs } from "./required-inputs.ts";

function inputAdditions(
  doc: TextDocument,
  span: Range,
  { text, title, review }: { text: string; title: string; review: string },
  diagnostic: Diagnostic,
) {
  return [title, review].map((name, index) => {
    const action = new CodeAction(name, CodeActionKind.QuickFix);
    action.diagnostics = [diagnostic];
    action.edit = new WorkspaceEdit();
    action.edit.replace(
      doc.uri,
      span,
      text,
      index === 1 ? { label: title, needsConfirmation: true } : undefined,
    );
    return action;
  });
}

function replacementFixes(
  doc: TextDocument,
  span: Range,
  replacements: string[],
  diagnostic?: Diagnostic,
) {
  const before = display(doc.getText(span));
  // Keep the direct choices together and in their original order.
  return [false, true].flatMap((review) =>
    replacements.map((replacement) => {
      const after = display(replacement);
      const fix = new CodeAction(
        review
          ? t("Review “{0}” → “{1}”…", before, after)
          : t("Replace “{0}” with “{1}”", before, after),
        CodeActionKind.QuickFix,
      );
      if (diagnostic) fix.diagnostics = [diagnostic];
      fix.edit = new WorkspaceEdit();
      fix.edit.replace(
        doc.uri,
        span,
        replacement,
        review
          ? { label: `${before} → ${after}`, needsConfirmation: true }
          : undefined,
      );
      return fix;
    }),
  );
}

type Request = {
  doc: TextDocument;
  kind: ValidationSection["kind"];
  text: string;
  // From the start of the section, like everything a check finds in it.
  offset: number;
  section: ValidationSection;
  source: CompletionSource;
  local: boolean;
  context: CodeActionContext;
  range(span: Span): Range;
  editable(): boolean;
  cancelled(): boolean;
};

function covers({ start, end }: Span, offset: number) {
  return start <= offset && offset <= end;
}

// Only when the problem is still exactly what the light bulb is about.
function selectorFixes(request: Request) {
  const { doc, kind, text, offset, context, range } = request;
  if (
    kind !== "script" ||
    !context.diagnostics.some(({ code }) => code === "script.selector")
  )
    return;
  for (const problem of selectorProblems(text, "script")) {
    const { replacements } = problem;
    if (!replacements?.length || !covers(problem, offset)) continue;
    const span = range(problem);
    const issue = context.diagnostics.find(
      ({ source, code, message, range }) =>
        source === "Spook" &&
        code === problem.code &&
        range.isEqual(span) &&
        message === problem.message,
    );
    if (issue) return replacementFixes(doc, span, replacements, issue);
  }
}

function durationFixes(request: Request, issue: Diagnostic) {
  const { doc, section, offset, range, editable } = request;
  const problem = durationProblems(section).find((p) => covers(p, offset));
  if (!problem?.replacement || !editable()) return;
  return replacementFixes(doc, range(problem), [problem.replacement], issue);
}

async function templateCallFixes(request: Request, data: HomeData) {
  const { doc, section, offset, range, cancelled } = request;
  const problems = await callProblems([section], data, cancelled).catch(
    () => [],
  );
  if (cancelled()) return;
  const problem = problems.find((p) => p.replacement && covers(p, offset));
  if (!problem?.replacement) return;
  return replacementFixes(doc, range(problem), [problem.replacement]);
}

function targetFixes({ doc }: Request, issue: Diagnostic) {
  const title = t("Choose a compatible entity…");
  const action = new CodeAction(title, CodeActionKind.QuickFix);
  action.command = {
    command: "spook.chooseActionTarget",
    title,
    arguments: [doc.uri, doc.version, doc.offsetAt(issue.range.start)],
  };
  return [action];
}

async function blueprintFixes(
  request: Request,
  kind: BlueprintKind,
  data: HomeData,
  issue: Diagnostic,
) {
  const { doc, text, offset, range, cancelled } = request;
  const installed = await instanceCatalog(text, kind, data).catch(() => []);
  if (cancelled()) return;
  const fix = blueprintIssues(text, installed).find(
    (problem) => problem.fix && covers(problem, offset),
  )?.fix;
  if (!fix) return;
  return inputAdditions(
    doc,
    range(fix),
    { ...fix, review: t("Review missing blueprint inputs…") },
    issue,
  );
}

async function scriptInputFixes(request: Request, issue: Diagnostic) {
  const { doc, kind, section, source, offset } = request;
  const { local, range, editable, cancelled } = request;
  const { data, readScript } = source;
  const check = data
    ? scriptInputProblems([section], data, cancelled)
    : local && readScript && kind !== "dashboard"
      ? localScriptInputProblems([section], readScript, cancelled)
      : undefined;
  if (!check) return;
  const problems = await check.catch(() => []);
  if (cancelled()) return;
  const problem = problems.find(
    (p) => p.code === issue.code && covers(p, offset),
  );
  if (!problem || !editable()) return;

  const { missing, replacement } = problem;
  if (missing) {
    const edit = scriptInputEdit(section, problem.start, missing);
    if (!edit) return;
    return inputAdditions(
      doc,
      range(edit),
      {
        text: edit.text,
        title: t("Add script inputs — {0}", missing.join(", ")),
        review: t("Review missing script inputs…"),
      },
      issue,
    );
  }
  if (!replacement) return;
  return replacementFixes(doc, range(problem), [replacement], issue);
}

async function responseFixes(
  request: Request,
  data: HomeData,
  issue: Diagnostic,
) {
  const { doc, section, offset, range, editable, cancelled } = request;
  const { code } = issue;
  const catalog = await data.actions().catch(() => undefined);
  if (cancelled() || !catalog?.known || typeof code !== "string") return;
  const plan = responseEdit(section, offset, code, catalog.services);
  if (!plan || !editable()) return;

  const target = range(plan);
  const fix = new CodeAction(plan.title, CodeActionKind.QuickFix);
  fix.diagnostics = [issue];
  fix.edit = new WorkspaceEdit();
  if (plan.snippet) {
    const edit = SnippetTextEdit.replace(
      target,
      new SnippetString(plan.snippet),
    );
    edit.keepWhitespace = true;
    fix.edit.set(doc.uri, [edit]);
  } else {
    fix.edit.replace(doc.uri, target, plan.text);
  }

  const review = new CodeAction(
    plan.snippet
      ? t("Review addition of required response_variable…")
      : t("Review removal of unsupported response_variable…"),
    CodeActionKind.QuickFix,
  );
  review.diagnostics = [issue];
  review.edit = new WorkspaceEdit();
  review.edit.replace(doc.uri, target, plan.text, {
    label: plan.title,
    needsConfirmation: true,
  });
  return [fix, review];
}

const valueCodes = new Set<unknown>([
  "input.value",
  "action.field",
  "trigger.field",
  "condition.field",
]);

// Fields that are missing, and names and values that look like a typo.
async function fieldFixes(
  request: Request,
  data: HomeData,
  unknownAction: boolean,
  unknownOption: boolean,
) {
  const { doc, kind, text, section, offset, context, local } = request;
  const { range, editable, cancelled } = request;
  const dashboard = kind === "dashboard";
  const schema = schemasFor(data);
  const checkValue =
    context.triggerKind !== CodeActionTriggerKind.Automatic ||
    context.diagnostics.some(
      ({ source, code }) => source === "Spook" && valueCodes.has(code),
    );
  const [plans, problems, unknown, support] = await Promise.all([
    requiredInputs(text, offset, data, local).catch(() => undefined),
    !checkValue
      ? []
      : local || dashboard
        ? configurationInputProblems([section], schema, cancelled, offset)
        : inputProblems(text, schema, cancelled, offset),
    unknownAction ? checkActions([section], data, cancelled) : [],
    unknownOption
      ? checkCapabilities([section], data, cancelled).catch(() => [])
      : [],
  ]);
  if (cancelled()) return;

  const matches = [
    ...unknown,
    ...support.filter(
      (issue) =>
        (issue.code === "action.option" || issue.code === "condition.state") &&
        !problems.some((problem) => problem.start === issue.start),
    ),
  ].filter((issue) => covers(issue, offset));
  const found =
    plans ||
    matches.length ||
    (dashboard
      ? problems.length
      : problems.some((issue) => issue.code !== undefined));
  if (found && !editable()) return;

  const actions = [...problems, ...matches].flatMap((problem) =>
    replacementFixes(doc, range(problem), problem.replacements),
  );
  for (const plan of plans ?? []) {
    const action = new CodeAction(
      t("Add missing required fields — {0}", plan.fields.join(", ")),
      CodeActionKind.QuickFix,
    );
    const edit = SnippetTextEdit.replace(
      range(plan),
      new SnippetString(plan.snippet),
    );
    edit.keepWhitespace = true;
    action.edit = new WorkspaceEdit();
    action.edit.set(doc.uri, [edit]);
    actions.push(action);
  }
  return actions;
}

export function registerInputFixes(resolve: ResolveSource) {
  return languages.registerCodeActionsProvider(
    yamlSelector,
    {
      async provideCodeActions(doc, { start }, context, token) {
        if (context.only && !context.only.contains(CodeActionKind.QuickFix))
          return;
        const cursor = doc.offsetAt(start);
        const source = await resolve(doc, cursor);
        if (!source?.kind || source.kind === "scene") return;
        const { data, text, kind, start: base } = source;
        const local = doc.uri.scheme !== "spook";
        const request: Request = {
          doc,
          kind,
          text,
          offset: cursor - base,
          section: { kind, text, start: 0, end: text.length },
          source,
          local,
          context,
          range: (span) => rangeOf(doc, span, base),
          editable: () => sectionEditable(doc, source),
          cancelled: () => token.isCancellationRequested || !source.current(),
        };
        if (request.cancelled()) return;

        const issueAt = (...codes: string[]) =>
          context.diagnostics.find(
            (issue) =>
              issue.source === "Spook" &&
              codes.some((code) => code === issue.code) &&
              issue.range.contains(start),
          );

        // The first problem that is found here is the one to solve, also when
        // it turns out to have no fix.
        const selector = selectorFixes(request);
        if (selector) return request.editable() ? selector : undefined;

        const duration = issueAt("duration.unit");
        if (duration) return durationFixes(request, duration);

        if (data && issueAt("template.call.keyword"))
          return templateCallFixes(request, data);

        const target = issueAt("action.target");
        if (data && target) return targetFixes(request, target);

        const blueprint = issueAt("blueprint.missing_input");
        if (
          data &&
          blueprint &&
          kind !== "dashboard" &&
          !local &&
          text.includes("use_blueprint")
        )
          return blueprintFixes(request, kind, data, blueprint);

        const input = issueAt("script.missing_input", "script.input_typo");
        if (input) return scriptInputFixes(request, input);

        if (!data) return;
        const response = issueAt(
          "action.response_required",
          "action.response_unsupported",
        );
        if (response && kind !== "dashboard")
          return responseFixes(request, data, response);

        return fieldFixes(
          request,
          data,
          !!issueAt("action.unknown"),
          !!issueAt("action.option", "condition.state"),
        );
      },
    },
    { providedCodeActionKinds: [CodeActionKind.QuickFix] },
  );
}
