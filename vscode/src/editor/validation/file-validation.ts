import {
  type Diagnostic,
  type ExtensionContext,
  type TextDocument,
  window,
  workspace,
} from "vscode";

import { displayName } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";
import { checkSections } from "../configuration/check-sections.ts";
import { flowPlaces } from "../configuration/quotes/places.ts";
import { problemsAt } from "../configuration/quotes/problems.ts";
import {
  configurationYaml,
  type Section,
  sectionMapping,
} from "../configuration/sections.ts";
import { rangeOf } from "../yaml/ranges.ts";
import { calmProblems, showEveryProblem } from "./calm/calm-problems.ts";
import { diagnosticFor, firstProblem, goTo } from "./home-findings.ts";
import { legacyKey } from "./modern-syntax.ts";
import { checkAfterAsking } from "./needed.ts";
import { type Finding, validateSection } from "./validation.ts";

type Quotes = ReturnType<typeof problemsAt>;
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

// What to show of the findings: other checks tell some of them already.
function untold(section: Section, findings: Finding[], quotes: Quotes) {
  return findings.filter(({ code, severity, span }) => {
    // The local cleanup provider owns legacy syntax and its fixes.
    if (severity !== "error") return !legacyKey(code);

    // A word without its quotes has a message already, with a fix.
    const text = section.text.slice(span.start, span.end);
    return !quotes.some(
      ({ start, end }) =>
        section.start + span.start <= start &&
        section.start + span.end >= end &&
        !text.includes("\n"),
    );
  });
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
      const items = untold(section, findings, quotes).map((finding) =>
        diagnosticFor(doc, finding, section.start),
      );

      show(doc, section, items);
      if (!explicit) return;

      showEveryProblem(doc.uri);
      const first = mistake
        ? rangeOf(doc, mistake)
        : firstProblem(items)?.range;
      // Not when the cursor went somewhere else in the meantime.
      const cursor = window.activeTextEditor?.selection.active;
      if (first && cursor && doc.offsetAt(cursor) === offset) goTo(doc, first);

      window.setStatusBarMessage(
        first || truncated || quotes.length
          ? t("Spook: See validation findings in Problems")
          : section.kind === "script"
            ? t("Spook: Script passed validation")
            : t("Spook: Automation passed validation"),
        5000,
      );
    } catch (error) {
      // No answer says nothing about the findings that are there. The next
      // change asks again.
      if (!explicit || !request.current()) return;

      if (own) show(doc, own, []);
      else forget(doc);
      throw error;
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
        !can(home, "editor.validate") ||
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
