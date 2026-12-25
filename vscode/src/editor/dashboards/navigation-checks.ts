import {
  Diagnostic,
  DiagnosticSeverity,
  type ExtensionContext,
  type TextDocument,
  window,
  workspace,
} from "vscode";

import { configurationYaml } from "../configuration/sections.ts";
import {
  type configurationProjects,
  folderOf,
} from "../configuration/workspace.ts";
import { calmProblems } from "../validation/calm/calm-problems.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";
import { rangeOf } from "../yaml/ranges.ts";
import { cardProblems } from "./card-problems.ts";
import { openDashboards } from "./dashboard-navigation.ts";
import { energyKeyProblems } from "./energy-keys.ts";
import { gestureProblems } from "./gestures/problems.ts";
import { registerNavigationFixes } from "./navigation-fixes.ts";
import { navigationProblems } from "./navigation-problems.ts";
import { referenceSource } from "./reference-source.ts";
import { visibilityProblems } from "./visibility/problems.ts";

// Absence in a capped server catalog cannot prove a broken link. Use only
// complete YAML documents in the same project or open on the same home.
export function registerNavigationChecks(
  context: ExtensionContext,
  projects: ReturnType<typeof configurationProjects>,
  lookup: DraftFiles["lookup"],
) {
  const navigation = calmProblems("spook.dashboardNavigation");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let revision = 0;
  async function checkNavigation(doc: TextDocument, request: number) {
    const draft = lookup(doc.uri);
    if (draft && (draft.kind !== "dashboard" || draft.accessIssue))
      return navigation.delete(doc.uri);
    const source = draft ? undefined : await projects.get(doc);
    if (request !== revision || doc.isClosed || (source && !source.current()))
      return;
    if (source && source.data.area(source.path) !== "dashboard")
      return navigation.delete(doc.uri);
    const id =
      draft?.ref.id ??
      source?.data
        .dashboardRoutes()
        .find(
          (row) => row.file === source.path && row.start === 0 && row.end === 0,
        )
        ?.path.slice(1);
    if (!draft && !source) return navigation.delete(doc.uri);

    // Nothing can be said about the cards while a line is unfinished.
    const parsed = configurationYaml(doc);
    if (parsed.errors.length) return;
    const open = draft && openDashboards(draft.home, lookup);
    const text = doc.getText();
    const layout = referenceSource(text, parsed);
    const found = [
      ...gestureProblems(text, parsed),
      ...(layout ? energyKeyProblems(text, layout) : []),
      ...(layout ? cardProblems(text, layout) : []),
      ...(layout ? visibilityProblems(text, layout) : []),
      ...(!draft?.isNew && id
        ? navigationProblems(
            text,
            id,
            (key) =>
              open
                ? open.get(key)?.getText()
                : source?.data.dashboardViews(key),
            parsed,
          )
        : []),
    ];
    navigation.set(
      doc.uri,
      found.map(({ start, end, code, message, replacement }) => {
        const issue = new Diagnostic(
          rangeOf(doc, { start, end }),
          message,
          DiagnosticSeverity.Warning,
        );
        issue.source = "Spook";
        issue.code = code;
        return Object.assign(issue, {
          replacement,
          original: text.slice(start, end),
        });
      }),
    );
  }

  function refresh() {
    const request = ++revision;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const visible = new Set(
        window.visibleTextEditors.map((editor) => editor.document),
      );
      navigation.keep(visible);
      for (const doc of visible)
        if (folderOf(doc.uri) || lookup(doc.uri)?.kind === "dashboard")
          void checkNavigation(doc, request);
    }, 300);
  }
  context.subscriptions.push(
    navigation,
    registerNavigationFixes(navigation),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (contentChanges.length && lookup(document.uri)?.kind === "dashboard")
        refresh();
    }),
    workspace.onDidOpenTextDocument((doc) => {
      if (lookup(doc.uri)?.kind === "dashboard") refresh();
    }),
    workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme === "spook") refresh();
    }),
    window.onDidChangeVisibleTextEditors(refresh),
    {
      dispose() {
        revision++;
        clearTimeout(timer);
      },
    },
  );
  refresh();
  return refresh;
}
