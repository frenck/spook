import { t } from "../../i18n.ts";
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
import { templateEntityReferences } from "./template-references.ts";
import { registerTargetFixes } from "./target-fixes.ts";
import { yamlSelector } from "../completion/source.ts";
import { folderOf } from "../configuration/workspace.ts";
import { configurationYaml } from "../configuration/sections.ts";
import { calmProblems } from "../validation/calm/calm-problems.ts";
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
  const problems = calmProblems("spook.targets");
  let renames = new EntityRenames();
  const timers = new Map<TextDocument, ReturnType<typeof setTimeout>>();
  const requests = new WeakMap<TextDocument, object>();
  const issues = new WeakMap<TextDocument, TargetIssue[]>();

  const templateWarnings = new Map<
    string,
    { items: Diagnostic[]; shown: Diagnostic[] }
  >();

  // A managed template check may arrive after local diagnostics. Keep its
  // dated rename message and restore the local warning when checks clear.
  function publish(uri: Uri) {
    const entry = templateWarnings.get(uri.toString());
    if (!entry) return;
    const checks = languages
      .getDiagnostics(uri)
      .filter(
        (item) =>
          item.source === "Spook templates" && item.code === "template.renamed",
      );
    const shown = entry.items.filter(
      (item) =>
        item.code !== "target.renamed" ||
        !checks.some((check) => check.range.contains(item.range)),
    );
    if (
      entry.shown.length === shown.length &&
      shown.every((item, i) => item === entry.shown[i])
    )
      return;
    entry.shown = shown;
    problems.set(uri, shown);
  }
  function cancel(doc: TextDocument) {
    clearTimeout(timers.get(doc));
    timers.delete(doc);
    requests.delete(doc);
    // The hover reads offsets, which an edit moves.
    issues.delete(doc);
  }
  function clear(doc: TextDocument) {
    cancel(doc);
    templateWarnings.delete(doc.uri.toString());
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
        templates: source.dashboard
          ? []
          : source.sections.flatMap(({ text, start, kind }) =>
              templateEntityReferences(text, kind).map((ref) => ({
                ...ref,
                start: start + ref.start,
                end: start + ref.end,
              })),
            ),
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
      templates:
        draft.kind === "dashboard" || draft.kind === "scene"
          ? []
          : templateEntityReferences(doc.getText(), draft.kind),
      refs: targetReferences(doc.getText(), draft.kind),
      busy: () => draft.busy || !!draft.accessIssue,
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
    if (requests.get(doc) !== request) return;
    if (!source) return clear(doc);

    // An unfinished line can hide the targets on every other line.
    if (!source.current() || configurationYaml(doc).errors.length) return;
    if (!source.refs.length && !source.templates.length) return clear(doc);
    const { data, refs } = source;
    const inventory = await data.inventory().catch(() => undefined);
    if (!inventory || requests.get(doc) !== request || !source.current())
      return;
    const found = targetIssues(refs, inventory, renames).filter(needsRepair);
    const templates = targetIssues(source.templates, inventory, renames).filter(
      (issue) => issue.renamedTo,
    );
    found.push(...templates);
    issues.set(doc, found);
    const items = found.map(({ ref, message, status, renamedTo }) => {
      const item = new Diagnostic(
        new Range(doc.positionAt(ref.start), doc.positionAt(ref.end)),
        message,
        DiagnosticSeverity.Warning,
      );
      item.source = "Spook";
      item.code = renamedTo ? "target.renamed" : "target." + status;
      return item;
    });
    if (templates.length && doc.uri.scheme === "spook") {
      templateWarnings.set(doc.uri.toString(), { items, shown: [] });
      publish(doc.uri);
    } else {
      templateWarnings.delete(doc.uri.toString());
      problems.set(doc.uri, items);
    }
  }
  function schedule(doc: TextDocument) {
    if (!workspace.getConfiguration("spook.checks").get("namesAndFields", true))
      return clear(doc);
    cancel(doc);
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
      else clear(doc);
    }
  }
  function refresh() {
    for (const doc of workspace.textDocuments) draftChanged(doc);
    refreshConfiguration();
  }
  context.subscriptions.push(
    problems,
    registerTargetFixes(resolve, () => renames),
    languages.onDidChangeDiagnostics(({ uris }) => {
      if (templateWarnings.size) for (const uri of uris) publish(uri);
    }),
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
            value: issue.renamedTo
              ? t("Renamed to {0}", issue.renamedTo)
              : t("Not found on this home"),
            description: issue.renamedTo
              ? issue.message
              : t(
                  "Use Quick Fix to choose a replacement from the connected home.",
                ),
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
      if (event.affectsConfiguration("spook.checks.namesAndFields")) refresh();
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
