import {
  type ExtensionContext,
  type TextDocument,
  type Uri,
  window,
  workspace,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { registerTriggerTools } from "../automations/trigger-tools.ts";
import type { ResolveSource } from "../completion/source.ts";
import { registerConfigurationHighlighting } from "../configuration/highlighting/provider.ts";
import type { registerLinkedEditor } from "../configuration/linked-editor.ts";
import type { ConfigurationProjects } from "../configuration/workspace.ts";
import type { Draft } from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";
import { registerIconCompletion } from "../icons/icon-completion.ts";
import { registerIconPreview } from "../icons/icon-preview.ts";
import { registerDocumentSymbols } from "../navigation/outline-provider.ts";
import { registerSelection } from "../navigation/selection-provider.ts";
import { registerNotes } from "../roundtrip/note-provider.ts";
import { registerScriptCalls } from "../scripts/call-editor.ts";
import { mayCallScript } from "../scripts/callers.ts";
import { registerTemplateChecks } from "../templates/template-problems.ts";
import { registerTargetPicker } from "../validation/capabilities/picker.ts";
import { visibleCapabilities } from "../validation/capabilities/visible.ts";
import { registerInputFixes } from "../validation/input-fixes.ts";
import { registerColors } from "./colors.ts";
import { DraftChecks } from "./draft-checks.ts";
import { FileInputChecks } from "./file-input-checks.ts";
import { registerFormatting } from "./format-provider.ts";
import { registerMistakeFixes } from "./mistakes/fixes.ts";
import { yamlMistakes } from "./mistakes/mistakes.ts";

export function registerYamlEditor(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
  dataFor: (doc: TextDocument) => HomeData | undefined,
  resolve: ResolveSource,
  linked: ReturnType<typeof registerLinkedEditor>["forValidation"],
  projects: ConfigurationProjects,
  invalidateScripts: () => void = () => {},
) {
  const { preview, refreshIcons } = registerIconPreview(context, resolve);
  let connected: Remote | undefined;
  const triggerIssues = registerTriggerTools(context, lookup);
  const checks = registerTemplateChecks(context, lookup, async (doc) => {
    const source = await linked(doc);
    return source?.data ? source : undefined;
  });

  const visible = () =>
    new Set(window.visibleTextEditors.map((editor) => editor.document));
  const capabilities = visibleCapabilities(
    () => connected,
    visible,
    refreshVisible,
  );
  const drafts = new DraftChecks({
    lookup,
    dataFor,
    triggerIssues,
    capabilities,
    preview,
  });
  const files = new FileInputChecks({
    linked,
    capabilities,
    preview,
    visible,
  });

  function refreshVisible() {
    drafts.catalogChanged(visible());
    files.refresh();
  }

  function refreshActions() {
    drafts.catalogChanged(workspace.textDocuments);
    files.refresh();
  }

  // The file provider can release a draft before our close handler runs.
  const scripts = new WeakMap<TextDocument, Draft>();
  function rememberScript(doc: TextDocument) {
    const draft = lookup(doc.uri);
    if (draft?.kind === "script") scripts.set(doc, draft);
    return scripts.get(doc);
  }
  workspace.textDocuments.forEach(rememberScript);
  function refreshCallers(doc: TextDocument) {
    const script = rememberScript(doc);
    // Nothing calls a script that the home does not have yet. The home says it
    // when it is there.
    if (!script || script.isNew) return;
    invalidateScripts();
    for (const caller of workspace.textDocuments) {
      if (
        caller !== doc &&
        !caller.isClosed &&
        dataFor(caller) &&
        mayCallScript(caller, script)
      ) {
        drafts.scriptChanged(caller);
      }
    }
  }

  context.subscriptions.push(
    drafts,
    files,
    capabilities,
    registerColors(),
    registerConfigurationHighlighting(),
    registerIconCompletion(resolve),
    registerDocumentSymbols(lookup),
    registerSelection(),
    registerInputFixes(resolve),
    registerNotes(lookup),
    registerMistakeFixes({ scheme: "spook" }, (doc) => {
      const draft = lookup(doc.uri);
      return draft && yamlMistakes(doc.getText(), draft.kind);
    }),
    registerTargetPicker(resolve),
    registerScriptCalls(resolve),
    registerFormatting(lookup, () => connected, projects),
    workspace.onDidOpenTextDocument((doc) => {
      refreshCallers(doc);
      void drafts.check(doc);
    }),
    workspace.onDidChangeTextDocument(({ document: doc, contentChanges }) => {
      if (!contentChanges.length || !lookup(doc.uri)) return;
      drafts.schedule(doc);
      refreshCallers(doc);
    }),
    workspace.onDidCloseTextDocument((doc) => {
      capabilities.set(doc);
      if (doc.uri.scheme !== "spook") return;
      refreshCallers(doc);
      drafts.close(doc);
    }),
    window.onDidChangeVisibleTextEditors(() => {
      capabilities.sync();
      refreshVisible();
    }),
    workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration("spook.cleanup") ||
        event.affectsConfiguration("spook.checks")
      )
        refreshActions();
    }),
  );

  return {
    changeHome(remote?: Remote) {
      capabilities.reset();
      drafts.forgetAnswers();
      connected = remote;
      checks(remote);
      files.clear();
      files.refresh();
      refreshIcons();
      for (const doc of workspace.textDocuments)
        if (doc.uri.scheme === "spook") void drafts.check(doc);
    },
    refreshConfiguration: () => files.refresh(),
    refreshActions,
    refreshVisible,
    refreshFileTemplates: checks.refreshFiles,
    forgetTemplateAnswers: checks.forgetAnswers,
  };
}
