import {
  Diagnostic,
  DiagnosticSeverity,
  languages,
  Range,
  window,
  workspace,
  type ExtensionContext,
  type TextDocument,
} from "vscode";
import type { HomeData } from "../home/home-data.ts";
import { needsRepair, targetIssues } from "../targets/target-health.ts";
import { configurationTargets } from "../targets/target-references.ts";
import type { Section } from "./sections.ts";
import { folderOf } from "./workspace.ts";

type LinkedConfiguration = {
  sections: Section[];
  data: HomeData;
  current: () => boolean;
};

export function registerConfigurationChecks(
  context: ExtensionContext,
  resolve: (doc: TextDocument) => Promise<LinkedConfiguration | undefined>,
) {
  const problems = languages.createDiagnosticCollection(
    "spook.configurationTargets",
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;

  async function check(doc: TextDocument, request: number) {
    const source = await resolve(doc);
    if (
      !source?.data.supportsTargets ||
      request !== generation ||
      !source.current()
    )
      return;
    const refs = configurationTargets(source.sections);
    if (!refs.length) return;
    const inventory = await source.data.inventory().catch(() => undefined);
    if (!inventory || request !== generation || !source.current()) return;
    const issues = targetIssues(refs, inventory).filter(needsRepair);
    problems.set(
      doc.uri,
      issues.map(({ ref, message, status }) => {
        const item = new Diagnostic(
          new Range(doc.positionAt(ref.start), doc.positionAt(ref.end)),
          message,
          DiagnosticSeverity.Warning,
        );
        item.source = "Spook";
        item.code = "target." + status;
        return item;
      }),
    );
  }

  function cancel() {
    generation++;
    clearTimeout(timer);
  }
  function refresh() {
    cancel();
    problems.clear();
    if (!workspace.getConfiguration("spook.targets").get("checkOnEdit", true))
      return;
    timer = setTimeout(() => {
      const visible = new Set(
        window.visibleTextEditors.map((editor) => editor.document),
      );
      for (const doc of visible)
        if (folderOf(doc.uri)) void check(doc, generation);
    }, 450);
  }

  context.subscriptions.push(
    problems,
    { dispose: cancel },
    window.onDidChangeVisibleTextEditors(refresh),
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("spook.targets.checkOnEdit")) refresh();
    }),
  );
  return refresh;
}
