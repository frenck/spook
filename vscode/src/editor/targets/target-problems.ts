import {
  Diagnostic,
  DiagnosticSeverity,
  Hover,
  languages,
  Range,
  window,
  workspace,
  type ExtensionContext,
  type TextDocument,
  type Uri,
} from "vscode";
import type { Draft } from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";
import { cardMarkdown } from "../completion/hover-markdown.ts";
import {
  EntityRenames,
  needsRepair,
  targetIssues,
  type TargetIssue,
} from "./target-health.ts";
import { registerTargetFixes } from "./target-fixes.ts";
import { targetReferences } from "./target-references.ts";

export function registerTargetProblems(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
  dataFor: (doc: TextDocument) => HomeData | undefined,
) {
  const problems = languages.createDiagnosticCollection("spook.targets");
  let renames = new EntityRenames();
  const timers = new Map<TextDocument, ReturnType<typeof setTimeout>>();
  const requests = new WeakMap<TextDocument, object>();
  const issues = new WeakMap<TextDocument, TargetIssue[]>();

  function clear(doc: TextDocument) {
    clearTimeout(timers.get(doc));
    timers.delete(doc);
    requests.delete(doc);
    issues.delete(doc);
    problems.delete(doc.uri);
  }
  async function check(doc: TextDocument, data: HomeData) {
    const draft = lookup(doc.uri);
    if (!draft || doc.isClosed || dataFor(doc) !== data) return;
    const refs = targetReferences(doc.getText(), draft.kind);
    if (!refs.length) return;
    const request = {};
    requests.set(doc, request);
    const inventory = await data.inventory().catch(() => undefined);
    if (
      !inventory ||
      requests.get(doc) !== request ||
      doc.isClosed ||
      dataFor(doc) !== data
    )
      return;
    const found = targetIssues(refs, inventory).filter(needsRepair);
    issues.set(doc, found);
    problems.set(
      doc.uri,
      found.map(({ ref, message, status }) => {
        const renamed = status === "missing" && renames.lookup(ref);
        const hint =
          renamed && inventory.registry.lookup("entity", renamed)
            ? " Renamed to " + renamed + "."
            : "";
        const item = new Diagnostic(
          new Range(doc.positionAt(ref.start), doc.positionAt(ref.end)),
          message + hint,
          DiagnosticSeverity.Warning,
        );
        item.source = "Spook";
        item.code = "target." + status;
        return item;
      }),
    );
  }
  function schedule(doc: TextDocument) {
    if (doc.uri.scheme !== "spook") return;
    clear(doc);
    const data = dataFor(doc);
    if (
      !data?.supportsTargets ||
      !workspace.getConfiguration("spook.targets").get("checkOnEdit", true)
    )
      return;
    timers.set(
      doc,
      setTimeout(() => {
        timers.delete(doc);
        void check(doc, data);
      }, 450),
    );
  }
  function refresh() {
    for (const doc of workspace.textDocuments) schedule(doc);
  }
  context.subscriptions.push(
    problems,
    registerTargetFixes(lookup, dataFor, () => renames),
    languages.registerHoverProvider(
      { scheme: "spook" },
      {
        provideHover(doc, position) {
          const offset = doc.offsetAt(position);
          const issue = issues
            .get(doc)
            ?.find(
              ({ ref, status }) =>
                status === "missing" &&
                ref.start <= offset &&
                offset <= ref.end,
            );
          if (!issue) return;
          const { ref } = issue;
          return new Hover(
            cardMarkdown({
              kind: ref.kind,
              title: ref.id,
              value: "Not found",
              description:
                "Use Quick Fix to choose a replacement from the connected home.",
            }),
            new Range(doc.positionAt(ref.start), doc.positionAt(ref.end)),
          );
        },
      },
    ),
    workspace.onDidOpenTextDocument(schedule),
    workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme === "spook") clear(doc);
    }),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (contentChanges.length) schedule(document);
    }),
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("spook.targets.checkOnEdit")) refresh();
    }),
    window.onDidChangeWindowState((state) => {
      if (state.focused) refresh();
    }),
    {
      dispose() {
        for (const timer of timers.values()) clearTimeout(timer);
      },
    },
  );
  return function update(type?: string, event?: unknown) {
    if (!type) renames = new EntityRenames();
    else if (type === "entity_registry_updated") renames.observe(event);
    else if (!type.endsWith("_registry_updated")) return;
    refresh();
  };
}
