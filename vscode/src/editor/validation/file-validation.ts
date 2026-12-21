import { t } from "../../i18n.ts";
import {
  Diagnostic,
  DiagnosticSeverity,
  languages,
  Range,
  Selection,
  window,
  workspace,
  type ExtensionContext,
  type TextDocument,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import { checkSections } from "../configuration/check-sections.ts";
import type { Section } from "../configuration/sections.ts";
import { openCommand } from "../workspace/document-commands.ts";
import { legacyKey } from "./modern-syntax.ts";
import { syntaxCode } from "./syntax-code.ts";
import { validateSection } from "./validation.ts";

type Source = { sections: Section[]; current(): boolean };

export function registerFileValidation(
  context: ExtensionContext,
  current: () => Remote | undefined,
  resolve: (doc: TextDocument) => Promise<Source | undefined>,
) {
  const issues = languages.createDiagnosticCollection("spook.fileValidation");
  const pending = new Map<TextDocument, ReturnType<typeof setTimeout>>();
  const checks = new Map<TextDocument, { current(): boolean }>();

  function clear(doc: TextDocument) {
    clearTimeout(pending.get(doc));
    pending.delete(doc);
    if (checks.delete(doc)) issues.delete(doc.uri);
  }

  async function check(doc: TextDocument, offset: number, explicit: boolean) {
    clear(doc);
    const home = current();
    if (
      !home ||
      !workspace.isTrusted ||
      doc.uri.scheme === "spook" ||
      doc.isClosed
    )
      return;
    const version = doc.version;
    let source: Source | undefined;
    const request = {
      current: (): boolean =>
        checks.get(doc) === request &&
        current() === home &&
        workspace.isTrusted &&
        !doc.isClosed &&
        version === doc.version &&
        (!source || source.current()),
    };
    checks.set(doc, request);
    try {
      source = await resolve(doc);
      if (!request.current()) return;
      const matches = source?.sections.filter(
        (s) => s.start <= offset && offset <= s.end,
      );
      const section = matches?.length === 1 && checkSections(doc, matches)[0];
      if (!section) {
        if (explicit)
          void window.showInformationMessage(
            t(
              "Place the cursor in a linked automation or script without tags, anchors, aliases, blueprints or apparent credentials.",
            ),
          );
        return;
      }
      const { findings, truncated } = await validateSection(home, section);
      if (!request.current()) return;
      // The local cleanup provider already owns legacy syntax and its fixes.
      const items = findings
        .filter((f) => f.severity === "error" || !legacyKey(f.code))
        .map((f) => {
          const error = f.severity === "error";
          const item = new Diagnostic(
            new Range(
              doc.positionAt(section.start + f.span.start),
              doc.positionAt(section.start + f.span.end),
            ),
            f.message,
            error
              ? DiagnosticSeverity.Error
              : f.severity === "warning"
                ? DiagnosticSeverity.Warning
                : DiagnosticSeverity.Information,
          );
          item.source = error ? "Home Assistant" : "Spook";
          item.code = error ? f.code : syntaxCode(f.code, f.path.at(-1));
          return item;
        });
      issues.set(doc.uri, items);
      if (!explicit) return;
      const first =
        items.find((i) => i.severity === DiagnosticSeverity.Error) ?? items[0];
      const editor = window.activeTextEditor;
      if (
        first &&
        editor?.document === doc &&
        doc.offsetAt(editor.selection.active) === offset
      ) {
        editor.selection = new Selection(first.range.start, first.range.end);
        editor.revealRange(first.range);
      }
      window.setStatusBarMessage(
        first || truncated
          ? t("Spook: See validation findings in Problems")
          : section.kind === "script"
            ? t("Spook: Script passed validation")
            : t("Spook: Automation passed validation"),
        5000,
      );
    } catch (error) {
      if (request.current() && explicit) throw error;
    }
  }

  function reset() {
    for (const doc of pending.keys()) clear(doc);
    for (const doc of checks.keys()) clear(doc);
  }

  context.subscriptions.push(
    openCommand("validateFileSection", async () => {
      const editor = window.activeTextEditor;
      if (editor)
        await check(
          editor.document,
          editor.document.offsetAt(editor.selection.active),
          true,
        );
    }),
    workspace.onDidChangeTextDocument(({ document: doc, contentChanges }) => {
      if (!contentChanges.length || doc.uri.scheme === "spook") return;
      clear(doc);
      const home = current();
      if (
        !workspace.isTrusted ||
        !home?.client.result.capabilities.includes("editor.validate") ||
        !/\.ya?ml$/i.test(doc.uri.path) ||
        window.activeTextEditor?.document !== doc ||
        !workspace.getConfiguration("spook.validation").get("checkOnEdit", true)
      )
        return;
      const offset = contentChanges[0].rangeOffset;
      pending.set(
        doc,
        setTimeout(() => {
          pending.delete(doc);
          if (home === current() && window.activeTextEditor?.document === doc)
            void check(doc, offset, false);
        }, 1000),
      );
    }),
    workspace.onDidCloseTextDocument(clear),
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("spook.validation.checkOnEdit")) reset();
    }),
    { dispose: reset },
    issues,
  );
  return {
    reset,
    refresh() {
      for (const [doc, request] of checks) if (!request.current()) clear(doc);
    },
  };
}
