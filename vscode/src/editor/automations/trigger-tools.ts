import {
  CodeAction,
  CodeActionKind,
  Diagnostic,
  DiagnosticSeverity,
  Hover,
  languages,
  Location,
  Range,
  WorkspaceEdit,
  type ExtensionContext,
  type Position,
  type TextDocument,
  type Uri,
} from "vscode";
import type { Draft } from "../drafts/draft.ts";
import { cardMarkdown } from "../completion/hover-markdown.ts";
import { triggerIds } from "./trigger-ids.ts";
import {
  triggerCard,
  triggerGroups,
  triggerProblem,
  triggerSummary,
} from "./trigger-groups.ts";
import { planTriggerRename, triggerIdText } from "./trigger-rename.ts";

function range(doc: TextDocument, entry: { start: number; end: number }) {
  return new Range(doc.positionAt(entry.start), doc.positionAt(entry.end));
}

function index(doc: TextDocument) {
  const entries = triggerIds(doc.getText()) ?? [];
  const groups = triggerGroups(entries);
  return { version: doc.version, entries, groups };
}

export function registerTriggerTools(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
) {
  const cache = new WeakMap<TextDocument, ReturnType<typeof index>>();
  function read(doc: TextDocument) {
    if (lookup(doc.uri)?.kind !== "automation") return;
    let result = cache.get(doc);
    if (!result || result.version !== doc.version) {
      result = index(doc);
      cache.set(doc, result);
    }
    return result;
  }

  function at(doc: TextDocument, position: Position) {
    const data = read(doc);
    if (!data) return;
    const offset = doc.offsetAt(position);
    const entry = data.entries.find(
      (item) => !item.implicit && item.start <= offset && offset <= item.end,
    );
    if (entry)
      return { entry, group: data.groups.get(entry.id)!, groups: data.groups };
  }

  const selector = { scheme: "spook" };
  context.subscriptions.push(
    languages.registerDefinitionProvider(selector, {
      provideDefinition(doc, position) {
        const match = at(doc, position);
        if (match?.entry.role !== "reference") return;
        return match.group.definitions.map(
          (entry) => new Location(doc.uri, range(doc, entry)),
        );
      },
    }),
    languages.registerReferenceProvider(selector, {
      provideReferences(doc, position, options) {
        const match = at(doc, position);
        if (!match) return;
        const { definitions, references } = match.group;
        const results = options.includeDeclaration
          ? [...definitions, ...references]
          : references;
        return results.map((entry) => new Location(doc.uri, range(doc, entry)));
      },
    }),
    languages.registerHoverProvider(selector, {
      provideHover(doc, position) {
        const match = at(doc, position);
        if (!match?.group.definitions.length) return;
        return new Hover(
          cardMarkdown(triggerCard(match.group)),
          range(doc, match.entry),
        );
      },
    }),
    languages.registerRenameProvider(selector, {
      prepareRename(doc, position) {
        const match = at(doc, position);
        if (!match) return;
        if (!match.group.definitions.length)
          throw new Error("Use Quick Fix to choose an existing trigger ID.");
        if (match.group.definitions.some((entry) => entry.implicit))
          throw new Error(
            "Give the trigger an explicit ID before renaming it.",
          );
        return { range: range(doc, match.entry), placeholder: match.group.id };
      },
      provideRenameEdits(doc, position, newName) {
        if (!at(doc, position)) return;
        const edit = new WorkspaceEdit();
        for (const change of planTriggerRename(
          doc.getText(),
          doc.offsetAt(position),
          newName,
        ))
          edit.replace(doc.uri, range(doc, change), change.text);
        return edit;
      },
    }),
    languages.registerCodeActionsProvider(
      selector,
      {
        provideCodeActions(doc, _selection, request) {
          const issue = request.diagnostics.find(
            (d) => d.source === "Spook" && d.code === "unknown-trigger-id",
          );
          if (!issue) return;
          const match = at(doc, issue.range.start);
          if (
            !match ||
            match.group.definitions.length ||
            match.entry.disabled ||
            match.entry.role !== "reference" ||
            !issue.range.isEqual(range(doc, match.entry))
          )
            return;
          const source = range(doc, match.entry);
          const actions: CodeAction[] = [];
          for (const group of match.groups.values()) {
            if (!group.definitions.some((entry) => !entry.disabled)) continue;
            const label = "Use trigger ID “" + group.id + "”";
            const action = new CodeAction(
              [label, triggerSummary(group)].filter(Boolean).join(" · "),
              CodeActionKind.QuickFix,
            );
            action.diagnostics = [issue];
            action.edit = new WorkspaceEdit();
            action.edit.replace(
              doc.uri,
              source,
              triggerIdText(doc.getText(source), group.id),
            );
            actions.push(action);
          }
          return actions;
        },
      },
      { providedCodeActionKinds: [CodeActionKind.QuickFix] },
    ),
  );

  return (doc: TextDocument) => {
    const issues: Diagnostic[] = [];
    const data = read(doc);
    if (!data) return issues;
    for (const group of data.groups.values()) {
      const problem = triggerProblem(group);
      if (!problem) continue;
      for (const entry of group.references) {
        if (entry.disabled) continue;
        const issue = new Diagnostic(
          range(doc, entry),
          problem,
          group.definitions.length
            ? DiagnosticSeverity.Information
            : DiagnosticSeverity.Warning,
        );
        issue.source = "Spook";
        issue.code = group.definitions.length
          ? "disabled-trigger-id"
          : "unknown-trigger-id";
        issues.push(issue);
      }
    }
    return issues;
  };
}
