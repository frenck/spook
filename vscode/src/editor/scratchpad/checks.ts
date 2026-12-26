import {
  Diagnostic,
  DiagnosticSeverity,
  Disposable,
  languages,
  type TextDocument,
  TextEdit,
  workspace,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { can, type Capability } from "../../protocol/capabilities.ts";
import { checkTemplate } from "../templates/template-check.ts";
import { formattedTemplate } from "../yaml/format-provider.ts";
import { rangeOf } from "../yaml/ranges.ts";
import { isScratch, scratchScheme } from "./address.ts";

const pause = 750;
const severity = {
  error: DiagnosticSeverity.Error,
  warning: DiagnosticSeverity.Warning,
  info: DiagnosticSeverity.Information,
};

// The checks and the formatting of a template, for a text that is nothing else.
export function scratchChecks(
  current: () => Remote | undefined,
  names: (doc: TextDocument) => string[],
) {
  const problems = languages.createDiagnosticCollection("spook-scratch");
  const waiting = new Map<TextDocument, ReturnType<typeof setTimeout>>();

  const able = (remote: Remote | undefined, what: Capability) =>
    workspace.isTrusted && can(remote, what);

  const asks = () =>
    workspace.getConfiguration("spook.checks").get("askHome", true);

  async function check(doc: TextDocument) {
    const remote = current();
    if (!remote || !able(remote, "template.check")) return;
    const { version } = doc;
    const known = names(doc);
    const here = () =>
      !doc.isClosed &&
      doc.version === version &&
      current() === remote &&
      asks() &&
      String(names(doc)) === String(known);
    const found = await checkTemplate(
      remote.client,
      doc.getText(),
      known,
    ).catch(() => undefined);
    // What it said about other lines stays when there is no answer.
    if (!found || !here()) return;
    problems.set(
      doc.uri,
      found.map(({ start, end, message, severity: level }) => {
        const problem = new Diagnostic(
          rangeOf(doc, { start, end }),
          message,
          severity[level],
        );
        problem.source = "Spook templates";
        return problem;
      }),
    );
  }

  function forget(doc: TextDocument) {
    clearTimeout(waiting.get(doc));
    waiting.delete(doc);
  }

  function later(doc: TextDocument) {
    if (!isScratch(doc.uri)) return;
    forget(doc);
    if (!asks()) {
      problems.delete(doc.uri);
      return;
    }
    waiting.set(
      doc,
      setTimeout(() => {
        waiting.delete(doc);
        void check(doc);
      }, pause),
    );
  }

  function refresh() {
    for (const doc of workspace.textDocuments) later(doc);
  }

  const formatting = languages.registerDocumentFormattingEditProvider(
    { scheme: scratchScheme },
    {
      async provideDocumentFormattingEdits(doc, _, token) {
        const remote = current();
        if (!remote || !able(remote, "template.format")) return;
        const text = doc.getText();
        const { version } = doc;
        const formatted = await formattedTemplate(
          remote,
          text.replaceAll("\r\n", "\n"),
        );
        if (
          formatted === undefined ||
          token.isCancellationRequested ||
          doc.version !== version
        )
          return;
        const whole = rangeOf(doc, { start: 0, end: text.length });
        return [TextEdit.replace(whole, formatted)];
      },
    },
  );

  return {
    later,
    refresh,
    // What a home said about a template is about that home.
    clear: () => problems.clear(),
    disposable: Disposable.from(
      problems,
      formatting,
      workspace.onDidOpenTextDocument(later),
      workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
        if (contentChanges.length) later(document);
      }),
      workspace.onDidCloseTextDocument((doc) => {
        if (!isScratch(doc.uri)) return;
        forget(doc);
        problems.delete(doc.uri);
      }),
      workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("spook.checks.askHome")) refresh();
      }),
      {
        dispose: () => {
          for (const doc of waiting.keys()) forget(doc);
        },
      },
    ),
  };
}
