import {
  Diagnostic,
  DiagnosticSeverity,
  type ExtensionContext,
  Hover,
  languages,
  type TextDocument,
  type Uri,
  window,
  workspace,
} from "vscode";

import { t } from "../../i18n.ts";
import { yamlSelector } from "../completion/source.ts";
import type { registerLinkedEditor } from "../configuration/linked-editor.ts";
import { configurationYaml } from "../configuration/sections.ts";
import { folderOf } from "../configuration/workspace.ts";
import type { Draft } from "../drafts/draft.ts";
import type { OfferHelper } from "../helpers/create.ts";
import { whileTyping } from "../home/cache.ts";
import type { HomeData } from "../home/home-data.ts";
import type { HoverCard } from "../hover/hover-card.ts";
import { cardMarkdown } from "../hover/hover-markdown.ts";
import {
  type CalmProblems,
  calmProblems,
  sortedProblems,
} from "../validation/calm/calm-problems.ts";
import { rangeOf } from "../yaml/ranges.ts";
import { sayMissing } from "./ignore/missing.ts";
import { registerTargetFixes } from "./target-fixes.ts";
import {
  EntityRenames,
  needsRepair,
  type TargetIssue,
  targetIssues,
} from "./target-health.ts";
import type { TargetReference } from "./target-references.ts";
import { targetSources } from "./target-source.ts";

function warningFor(
  doc: TextDocument,
  { ref, message, status, renamedTo }: TargetIssue,
) {
  const item = new Diagnostic(
    rangeOf(doc, ref),
    message,
    DiagnosticSeverity.Warning,
  );
  item.source = "Spook";
  item.code = renamedTo ? "target.renamed" : "target." + status;
  // The panel never has what is only disabled.
  return status === "missing"
    ? sayMissing(item, { finds: ref.kind, id: ref.id })
    : item;
}

function missingCard({ ref, message, renamedTo }: TargetIssue): HoverCard {
  const { kind, id: title } = ref;
  return renamedTo
    ? {
        kind,
        title,
        value: t("Renamed to {0}", renamedTo),
        description: message,
      }
    : {
        kind,
        title,
        value: t("Not found on this home"),
        description: t(
          "Use Quick Fix to choose a replacement from the connected home.",
        ),
      };
}

// A managed template check may arrive after local diagnostics. Keep its
// dated rename message and restore the local warning when checks clear.
class TemplateWarnings {
  private readonly problems: CalmProblems;
  private readonly entries = new Map<
    string,
    { items: Diagnostic[]; shown: Diagnostic[] }
  >();

  constructor(problems: CalmProblems) {
    this.problems = problems;
  }

  show(uri: Uri, items: Diagnostic[]) {
    this.entries.set(uri.toString(), { items, shown: [] });
    this.publish(uri);
  }

  forget(uri: Uri) {
    this.entries.delete(uri.toString());
  }

  publish(uri: Uri) {
    const entry = this.entries.get(uri.toString());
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
    this.problems.set(uri, shown);
  }
}

export function registerTargetProblems(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
  dataFor: (doc: TextDocument) => HomeData | undefined,
  linked: ReturnType<typeof registerLinkedEditor>["resolve"],
  offerHelper?: OfferHelper,
) {
  const problems = calmProblems("spook.targets");
  // The connection is gone. Without a home to ask again, what is there stays.
  let away = false;
  let renames = new EntityRenames();
  const timers = new Map<TextDocument, ReturnType<typeof setTimeout>>();
  const requests = new WeakMap<TextDocument, object>();
  const issues = new WeakMap<TextDocument, TargetIssue[]>();
  const resolve = targetSources(lookup, dataFor, linked);
  const warnings = new TemplateWarnings(problems);

  function cancel(doc: TextDocument) {
    clearTimeout(timers.get(doc));
    timers.delete(doc);
    requests.delete(doc);
    // The hover reads offsets, which an edit moves.
    issues.delete(doc);
  }
  function clear(doc: TextDocument) {
    cancel(doc);
    warnings.forget(doc.uri);
    problems.delete(doc.uri);
  }
  async function check(doc: TextDocument) {
    const request = {};
    requests.set(doc, request);
    const source = await resolve(doc);
    if (requests.get(doc) !== request) return;
    if (!source) return away ? undefined : clear(doc);

    // An unfinished line can hide the targets on every other line.
    if (!source.current() || configurationYaml(doc).errors.length) return;
    if (!source.refs.length && !source.templates.length) return clear(doc);
    const { data, refs } = source;
    async function look(age?: number) {
      const inventory = await data.inventory(age).catch(() => undefined);
      if (!inventory || requests.get(doc) !== request || !source?.current())
        return;
      const templates = targetIssues(
        source.templates,
        inventory,
        renames,
      ).filter((issue) => issue.renamedTo);
      const found = targetIssues(refs, inventory, renames).filter(needsRepair);
      return { templates, found: [...found, ...templates] };
    }
    let seen = await look(whileTyping);
    // An entity that was made just now is not in an older list.
    if (seen?.found.some(({ status }) => status === "missing"))
      seen = await look();
    if (!seen) return;
    const { found, templates } = seen;
    issues.set(doc, found);
    const items = found.map((issue) => warningFor(doc, issue));
    if (templates.length && doc.uri.scheme === "spook") {
      warnings.show(doc.uri, items);
    } else {
      warnings.forget(doc.uri);
      problems.set(doc.uri, items);
    }
  }
  function schedule(doc: TextDocument) {
    if (!workspace.getConfiguration("spook.checks").get("namesAndFields", true))
      return clear(doc);
    if (away) return;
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
    if (away) return;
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
    registerTargetFixes(resolve, () => renames, offerHelper),
    languages.onDidChangeDiagnostics(({ uris }) => {
      for (const uri of uris) warnings.publish(uri);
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
        // What is ignored has a hover of its own, which says so.
        if (
          !issue ||
          sortedProblems(doc.uri).quiet.some(({ range }) =>
            range.contains(position),
          )
        )
          return;
        return new Hover(
          cardMarkdown(missingCard(issue)),
          rangeOf(doc, issue.ref),
        );
      },
    }),
    window.onDidChangeVisibleTextEditors(refreshConfiguration),
    workspace.onDidOpenTextDocument(draftChanged),
    workspace.onDidCloseTextDocument(clear),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (!contentChanges.length) return;
      if (away) cancel(document);
      draftChanged(document);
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
  function hold() {
    away = true;
    for (const doc of [...timers.keys()]) cancel(doc);
  }
  function update(type?: string, event?: unknown) {
    away = false;
    if (!type) renames = new EntityRenames();
    else if (type === "entity_registry_updated") renames.observe(event);
    else if (!type.endsWith("_registry_updated")) return;
    refresh();
  }
  return {
    update,
    hold,
    refreshConfiguration,
    resolve,
    renamed: (ref: TargetReference) => renames.lookup(ref),
  };
}
