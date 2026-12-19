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
import { cardMarkdown } from "../hover/hover-markdown.ts";
import {
  EntityRenames,
  needsRepair,
  targetIssues,
  type TargetIssue,
} from "./target-health.ts";
import { registerTargetFixes } from "./target-fixes.ts";
import { yamlSelector } from "../completion/source.ts";
import { folderOf } from "../configuration/workspace.ts";
import type { registerLinkedEditor } from "../configuration/linked-editor.ts";
import {
  configurationTargets,
  targetReferences,
  type TargetReference,
} from "./target-references.ts";

export function registerTargetProblems(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
  dataFor: (doc: TextDocument) => HomeData | undefined,
  linked: ReturnType<typeof registerLinkedEditor>["resolve"],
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
  async function resolve(doc: TextDocument) {
    if (doc.uri.scheme !== "spook") {
      const source = await linked(doc);
      if (!source?.data.supportsTargets || !source.current()) return;
      return {
        data: source.data,
        current: source.current,
        kind: source.dashboard
          ? ("dashboard" as const)
          : { domain: source.domain },
        refs: source.dashboard
          ? targetReferences(doc.getText(), "dashboard")
          : configurationTargets(source.sections),
      };
    }
    const draft = lookup(doc.uri);
    const data = dataFor(doc);
    if (!draft || doc.isClosed || !data?.supportsTargets) return;
    const version = doc.version;
    return {
      data,
      kind: draft.kind,
      refs: targetReferences(doc.getText(), draft.kind),
      busy: () => draft.busy,
      current: () =>
        !doc.isClosed &&
        version === doc.version &&
        dataFor(doc) === data &&
        lookup(doc.uri) === draft,
    };
  }
  async function check(doc: TextDocument) {
    const request = {};
    requests.set(doc, request);
    const source = await resolve(doc);
    if (
      !source?.refs.length ||
      !source.current() ||
      requests.get(doc) !== request
    )
      return;
    const { data, refs } = source;
    const inventory = await data.inventory().catch(() => undefined);
    if (!inventory || requests.get(doc) !== request || !source.current())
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
    clear(doc);
    if (!workspace.getConfiguration("spook.targets").get("checkOnEdit", true))
      return;
    timers.set(
      doc,
      setTimeout(() => {
        timers.delete(doc);
        void check(doc);
      }, 450),
    );
  }
  function draftChanged(doc: TextDocument) {
    if (doc.uri.scheme === "spook") schedule(doc);
  }
  function refreshConfiguration() {
    const visible = new Set(
      window.visibleTextEditors.map((editor) => editor.document),
    );
    for (const doc of workspace.textDocuments) {
      if (doc.uri.scheme === "spook") continue;
      if (visible.has(doc) && folderOf(doc.uri)) schedule(doc);
      else if (timers.has(doc) || requests.has(doc)) clear(doc);
    }
  }
  function refresh() {
    for (const doc of workspace.textDocuments) draftChanged(doc);
    refreshConfiguration();
  }
  context.subscriptions.push(
    problems,
    registerTargetFixes(resolve, () => renames),
    languages.registerHoverProvider(yamlSelector, {
      provideHover(doc, position) {
        const offset = doc.offsetAt(position);
        const issue = issues
          .get(doc)
          ?.find(
            ({ ref, status }) =>
              status === "missing" && ref.start <= offset && offset <= ref.end,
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
    }),
    window.onDidChangeVisibleTextEditors(refreshConfiguration),
    workspace.onDidOpenTextDocument(draftChanged),
    workspace.onDidCloseTextDocument(clear),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (contentChanges.length) draftChanged(document);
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
  function update(type?: string, event?: unknown) {
    if (!type) renames = new EntityRenames();
    else if (type === "entity_registry_updated") renames.observe(event);
    else if (!type.endsWith("_registry_updated")) return;
    refresh();
  }
  return {
    update,
    refreshConfiguration,
    resolve,
    renamed: (ref: TargetReference) => renames.lookup(ref),
  };
}
