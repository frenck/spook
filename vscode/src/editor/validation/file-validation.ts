import { t } from "../../i18n.ts";
import {
  Diagnostic,
  DiagnosticSeverity,
  Range,
  Selection,
  window,
  workspace,
  type ExtensionContext,
  type TextDocument,
} from "vscode";
import { displayName } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { checkSections } from "../configuration/check-sections.ts";
import { flowPlaces } from "../configuration/quotes/places.ts";
import { problemsAt } from "../configuration/quotes/problems.ts";
import {
  configurationYaml,
  sectionMapping,
  type Section,
} from "../configuration/sections.ts";
import { calmProblems, showEveryProblem } from "./calm/calm-problems.ts";
import { legacyKey } from "./modern-syntax.ts";
import { checkAfterAsking } from "./needed.ts";
import { syntaxCode } from "./syntax-code.ts";
import { validateSection } from "./validation.ts";

type Source = {
  sections: Section[];
  mistakes?: () => { start: number; end: number }[];
  current(): boolean;
};

function nameOf(doc: TextDocument, section: Section) {
  const alias = sectionMapping(section)?.get("alias");
  return typeof alias === "string" && alias.trim()
    ? displayName(alias, alias)
    : doc.uri.path.slice(doc.uri.path.lastIndexOf("/") + 1);
}

export function registerFileValidation(
  context: ExtensionContext,
  current: () => Remote | undefined,
  resolve: (doc: TextDocument) => Promise<Source | undefined>,
) {
  const issues = calmProblems("spook.fileValidation");
  const pending = new Map<TextDocument, ReturnType<typeof setTimeout>>();
  const checks = new Map<TextDocument, { current(): boolean }>();
  const found = new Map<TextDocument, Diagnostic[]>();

  function cancel(doc: TextDocument) {
    clearTimeout(pending.get(doc));
    pending.delete(doc);
    checks.delete(doc);
  }
  function forget(doc: TextDocument) {
    if (found.delete(doc)) issues.delete(doc.uri);
  }
  function clear(doc: TextDocument) {
    cancel(doc);
    forget(doc);
  }

  // One section is checked at a time. Findings in the others stay.
  function show(doc: TextDocument, section: Section, items: Diagnostic[]) {
    const top = doc.positionAt(section.start).line;
    const bottom = doc.positionAt(section.end).line;
    const others = (found.get(doc) ?? []).filter(
      ({ range }) => range.end.line < top || range.start.line > bottom,
    );
    found.set(doc, [...others, ...items]);
    issues.set(doc.uri, [...others, ...items]);
  }

  async function check(doc: TextDocument, offset: number, explicit: boolean) {
    cancel(doc);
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
    let own: Section | undefined;
    try {
      source = await resolve(doc);
      if (!request.current()) return;
      const matches = source?.sections.filter(
        (s) => s.start <= offset && offset <= s.end,
      );
      if (matches?.length === 1) [own] = matches;
      const section = own && checkSections(doc, [own])[0];
      if (!section) {
        // A line somebody has not finished can make the file unreadable. That
        // says nothing about the findings on the other lines.
        if (!configurationYaml(doc).errors.length) {
          if (own) show(doc, own, []);
          else forget(doc);
        }
        if (explicit)
          void window.showInformationMessage(
            t(
              "Place the cursor in a linked automation or script without tags, anchors, aliases, blueprints or apparent credentials.",
            ),
          );
        return;
      }
      // Home Assistant sees the same mistake, and says less about it.
      const mistake = source
        ?.mistakes?.()
        .find(({ start }) => section.start <= start && start <= section.end);
      const validate = (approved?: string[]) =>
        validateSection(home, section, approved);
      const checked = mistake
        ? { findings: [], truncated: false }
        : explicit
          ? await checkAfterAsking(
              nameOf(doc, section),
              validate,
              request.current,
            )
          : await validate();
      if (!checked || !request.current()) return;
      const { findings, truncated } = checked;
      const root = sectionMapping(section);
      const quotes = root ? problemsAt(flowPlaces(root, section.kind)) : [];
      // A word without its quotes has a message already, with a fix.
      const told = ({ span }: (typeof findings)[number]) =>
        quotes.some(
          ({ start, end }) =>
            section.start + span.start <= start &&
            section.start + span.end >= end &&
            !doc
              .getText()
              .slice(section.start + span.start, section.start + span.end)
              .includes("\n"),
        );
      // The local cleanup provider already owns legacy syntax and its fixes.
      const items = findings
        .filter((f) => f.severity === "error" || !legacyKey(f.code))
        .filter((f) => f.severity !== "error" || !told(f))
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
      show(doc, section, items);
      if (!explicit) return;

      showEveryProblem(doc.uri);
      const first = mistake
        ? new Range(doc.positionAt(mistake.start), doc.positionAt(mistake.end))
        : (
            items.find((i) => i.severity === DiagnosticSeverity.Error) ??
            items[0]
          )?.range;
      const editor = window.activeTextEditor;
      if (
        first &&
        editor?.document === doc &&
        doc.offsetAt(editor.selection.active) === offset
      ) {
        editor.selection = new Selection(first.start, first.end);
        editor.revealRange(first);
      }
      window.setStatusBarMessage(
        first || truncated || quotes.length
          ? t("Spook: See validation findings in Problems")
          : section.kind === "script"
            ? t("Spook: Script passed validation")
            : t("Spook: Automation passed validation"),
        5000,
      );
    } catch (error) {
      if (!request.current()) return;
      if (own) show(doc, own, []);
      else forget(doc);
      if (explicit) throw error;
    }
  }

  function reset() {
    for (const doc of pending.keys()) clear(doc);
    for (const doc of checks.keys()) clear(doc);
    for (const doc of found.keys()) clear(doc);
  }

  context.subscriptions.push(
    workspace.onDidChangeTextDocument(({ document: doc, contentChanges }) => {
      if (!contentChanges.length || doc.uri.scheme === "spook") return;
      const home = current();
      if (
        !workspace.isTrusted ||
        !home?.client.result.capabilities.includes("editor.validate") ||
        !/\.ya?ml$/i.test(doc.uri.path) ||
        window.activeTextEditor?.document !== doc ||
        !workspace.getConfiguration("spook.checks").get("askHome", true)
      )
        return clear(doc);
      cancel(doc);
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
      if (event.affectsConfiguration("spook.checks.askHome")) reset();
    }),
    { dispose: reset },
    issues,
  );
  return {
    reset,
    async manual() {
      const editor = window.activeTextEditor;
      if (editor)
        await check(
          editor.document,
          editor.document.offsetAt(editor.selection.active),
          true,
        );
    },
    // A file can leave the configuration while its findings show.
    async refresh() {
      for (const doc of found.keys())
        if (!(await resolve(doc).catch(() => undefined))) clear(doc);
    },
  };
}
