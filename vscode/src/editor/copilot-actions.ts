import { chatEnabled, prepareQuestion, stageChat } from "./copilot-chat.ts";
import {
  CodeAction,
  CodeActionKind,
  commands,
  languages,
  window,
  workspace,
  type ExtensionContext,
  type TextDocument,
  type Uri,
} from "vscode";
import { t } from "../i18n.ts";
import { yamlSelector } from "./completion/source.ts";
import { possibleCredential } from "./configuration/credentials.ts";
import type { Draft } from "./drafts/draft.ts";

type Editor = {
  configuration: () => boolean;
  dashboard: () => boolean;
  topics: () => string;
  lookup: (uri: Uri) => Draft | undefined;
  tools: ReadonlySet<string>;
};

function eligible(doc: TextDocument, editor: Editor) {
  if (
    !chatEnabled() ||
    doc.isClosed ||
    window.activeTextEditor?.document !== doc ||
    /(?:^|\/)(?:secrets\.ya?ml$|\.storage\/)/i.test(doc.uri.path)
  )
    return false;
  const scheme = doc.uri.scheme;
  if (scheme === "spook") {
    const draft = editor.lookup(doc.uri);
    return !!draft && !draft.accessIssue && !draft.busy;
  }
  return (
    scheme === "spook-trace" ||
    scheme === "spook-saved" ||
    scheme === "spook-shared" ||
    doc.languageId === "spook-jinja" ||
    editor.configuration()
  );
}

type Issue = { uri: string; version: number; line: number; propose?: boolean };
export function registerCopilotActions(
  context: ExtensionContext,
  editor: Editor,
) {
  function stagingEnabled() {
    return (
      editor.tools.has("spook_stage_proposal") &&
      workspace.getConfiguration("spook.ai").get("editorTools", true)
    );
  }
  async function ask(uri?: Uri, issue?: Issue) {
    const active = window.activeTextEditor;
    if (!active) return;
    const { document: doc, selection } = active;
    const { version } = doc;
    if (
      (uri && uri.toString() !== doc.uri.toString()) ||
      !eligible(doc, editor) ||
      (issue &&
        (issue.uri !== doc.uri.toString() ||
          issue.version !== version ||
          !Number.isSafeInteger(issue.line) ||
          issue.line < 1))
    )
      return;
    // The host can add implicit context even when we attach nothing.
    if (possibleCredential(doc.getText())) {
      void window.showWarningMessage(
        t(
          "This document may contain credentials. Open a redacted copy before using Copilot.",
        ),
      );
      return;
    }
    const scheme = doc.uri.scheme;
    const draft = editor.lookup(doc.uri);
    const file = editor.configuration();
    const yaml = !!draft || file;
    const topics = file ? editor.topics().split(" ") : [];
    const dashboard =
      draft?.kind === "dashboard" || (file && editor.dashboard());
    const options: {
      label: string;
      tools: string[];
      propose?: boolean;
      simulation?: boolean;
    }[] = [];
    const propose = () =>
      options.push({
        label: t("Propose a fix for review"),
        tools: ["spookContext", "spookStageProposal"],
        propose: true,
      });
    const add = (label: string, ...tools: string[]) =>
      options.push({ label, tools });
    if (issue?.propose) {
      if (!yaml || !stagingEnabled()) return;
      propose();
    } else if (issue)
      add(
        t("Explain this Home Assistant problem and suggest a fix"),
        "spookValidate",
      );
    else if (scheme === "spook-trace")
      add(t("Explain the selected step in this run"), "spookTrace");
    else if (doc.languageId === "spook-jinja")
      add(t("Explain this Home Assistant template"));
    else {
      if (!selection.isEmpty)
        add(t("Review the selected Home Assistant YAML"), "spookContext");
      if (
        draft &&
        draft.original !== undefined &&
        draft.original !== doc.getText()
      )
        add(
          t("Review unpublished changes to this draft"),
          "spookDraftDiff",
          "spookValidate",
        );
      if (yaml && stagingEnabled()) propose();
      if (dashboard)
        add(t("Build or troubleshoot a dashboard"), "spookSelection");
      add(
        t("Review Home Assistant YAML"),
        "spookContext",
        ...(file ? ["spookProject"] : []),
      );
      if (file) {
        add(
          t("Explain this project’s structure and conventions"),
          "spookProject",
        );
        add(t("Review this project for configuration problems"), "spookHealth");
        if (topics.includes("automation") || topics.includes("script"))
          add(
            t("Trace the impact of changing this automation or script"),
            "spookImpact",
            "spookReferences",
          );
      }
      if (
        !dashboard &&
        (draft?.kind === "automation" || topics.includes("automation"))
      ) {
        options.push({
          label: t("Simulate a Restart, Reload or Second Trigger…"),
          simulation: true,
          tools: [],
        });
        add(
          t("What happens on restart, reload or a second trigger?"),
          "spookScenario",
        );
      }
      if (yaml) {
        add(t("Explain this Home Assistant template"), "spookSelection");

        if (file)
          add(
            t("Check what depends on the entity at the cursor"),
            "spookReferences",
          );
      }
    }
    const picked =
      options.length === 1
        ? options[0]
        : await window.showQuickPick(options, {
            title: t("Ask Copilot…"),
            placeHolder: t("Choose a question to review in chat"),
          });
    if (
      !picked ||
      !eligible(doc, editor) ||
      window.activeTextEditor !== active ||
      version !== doc.version ||
      !selection.isEqual(active.selection) ||
      editor.lookup(doc.uri) !== draft
    )
      return;
    if (picked.simulation) {
      await commands.executeCommand("spook.automationSimulation");
      return;
    }
    const line = issue?.line ?? selection.start.line + 1;
    const end = issue
      ? line
      : Math.max(line, selection.end.line + (selection.end.character ? 1 : 0));
    const location =
      scheme === "spook-trace"
        ? ""
        : line === end
          ? t("Line {0}", line)
          : t("Lines {0}–{1}", line, end);
    const refs = workspace.getConfiguration("spook.ai").get("editorTools", true)
      ? context.extension.packageJSON.contributes.languageModelTools
          .filter(
            (tool: { name: string; toolReferenceName: string }) =>
              editor.tools.has(tool.name) &&
              picked.tools.includes(tool.toolReferenceName) &&
              (yaml || scheme === "spook-trace"),
          )
          .map(
            (tool: { toolReferenceName: string }) =>
              "#" + tool.toolReferenceName,
          )
          .join(" ")
      : "";
    if (picked.propose) {
      if (!stagingEnabled()) return;
      await stageChat(
        [
          picked.label,
          location,
          refs,
          t(
            "Validate and stage the smallest correction for review. Do not edit files, publish or run actions. Ask for a redacted excerpt if needed.",
          ),
        ].join(" · "),
      );
      return;
    }
    await prepareQuestion(picked.label, location, refs);
  }

  context.subscriptions.push(
    commands.registerCommand("spook.askCopilot", (uri?: Uri) => ask(uri)),
    commands.registerCommand("spook.explainProblem", (issue: Issue) =>
      ask(undefined, issue),
    ),
    languages.registerCodeActionsProvider(
      [...yamlSelector, { language: "spook-jinja" }],
      {
        provideCodeActions(doc, range, ctx, token) {
          if (
            token.isCancellationRequested ||
            !ctx.diagnostics.length ||
            (ctx.only && !ctx.only.contains(CodeActionKind.QuickFix)) ||
            !eligible(doc, editor)
          )
            return;
          const problem = ctx.diagnostics.find(
            (d) =>
              ["Spook", "Spook templates", "Home Assistant"].includes(
                d.source ?? "",
              ) && d.range.intersection(range),
          );
          if (!problem) return;
          const action = new CodeAction(
            t("Explain with Copilot…"),
            CodeActionKind.QuickFix,
          );
          // Do not set diagnostics. VS Code would list this above direct fixes.
          action.command = {
            command: "spook.explainProblem",
            title: action.title,
            arguments: [
              {
                uri: doc.uri.toString(),
                version: doc.version,
                line: problem.range.start.line + 1,
              },
            ],
          };
          if (
            !stagingEnabled() ||
            !(editor.configuration() || editor.lookup(doc.uri))
          )
            return [action];
          const fix = new CodeAction(
            t("Propose a fix for review"),
            CodeActionKind.QuickFix,
          );
          fix.command = {
            command: "spook.explainProblem",
            title: fix.title,
            arguments: [{ ...action.command.arguments![0], propose: true }],
          };
          return [action, fix];
        },
      },
      { providedCodeActionKinds: [CodeActionKind.QuickFix] },
    ),
  );
}
