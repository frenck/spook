import { t } from "../../i18n.ts";
import { display } from "../explore/inspection/attributes.ts";
import { flowContext } from "../configuration/package-scope.ts";
import {
  CodeAction,
  CodeActionKind,
  Diagnostic,
  DiagnosticSeverity,
  Disposable,
  type DocumentSelector,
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
import { sayMissing } from "../targets/ignore/missing.ts";
import { cardMarkdown } from "../hover/hover-markdown.ts";
import {
  cachedAnalysis,
  checkSectionEdit,
  documentSections,
} from "../configuration/sections.ts";
import type { ConfigurationFile } from "../configuration/file-providers.ts";
import {
  triggerCard,
  configurationTriggers,
  triggerAlternatives,
  triggerAt,
  triggerScope,
  triggerProblem,
  triggerSummary,
} from "./trigger-groups.ts";
import { triggerLocations } from "./trigger-navigation.ts";
import { planTriggerRename, triggerIdText } from "./trigger-rename.ts";

function range(doc: TextDocument, entry: { start: number; end: number }) {
  return new Range(doc.positionAt(entry.start), doc.positionAt(entry.end));
}

type Scopes = ReturnType<typeof configurationTriggers>;

const localScopes = cachedAnalysis((doc, domain) =>
  configurationTriggers(documentSections(doc, domain)),
);

export function configurationTriggerIssues(
  doc: TextDocument,
  domain?: string,
): Diagnostic[] {
  return diagnostics(doc, localScopes(doc, domain));
}

export function registerConfigurationTriggers(
  local: ConfigurationFile,
): Disposable {
  return providers(local.selector, async (doc) => {
    const source = await local.source(doc);
    if (source?.current()) return localScopes(doc, flowContext(source));
  });
}

export function registerTriggerTools(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
) {
  const managed = cachedAnalysis((doc) => [triggerScope(doc.getText())]);
  function read(doc: TextDocument) {
    if (lookup(doc.uri)?.kind === "automation") return managed(doc);
  }
  context.subscriptions.push(providers({ scheme: "spook" }, read));
  return (doc: TextDocument) => diagnostics(doc, read(doc) ?? []);
}

function providers(
  selector: DocumentSelector,
  read: (doc: TextDocument) => Scopes | undefined | Promise<Scopes | undefined>,
) {
  async function at(doc: TextDocument, position: Position) {
    const version = doc.version;
    const scopes = await read(doc);
    if (scopes && doc.version === version)
      return triggerAt(scopes, doc.offsetAt(position));
  }

  async function locations(
    doc: TextDocument,
    position: Position,
    mode: "definition" | "references" | "all",
  ) {
    const version = doc.version;
    const scopes = await read(doc);
    if (!scopes || doc.version !== version || doc.isClosed) return;
    return triggerLocations(scopes, doc.offsetAt(position), mode)?.map(
      (entry) => new Location(doc.uri, range(doc, entry)),
    );
  }

  return Disposable.from(
    languages.registerDefinitionProvider(selector, {
      provideDefinition(doc, position) {
        return locations(doc, position, "definition");
      },
    }),
    languages.registerReferenceProvider(selector, {
      provideReferences(doc, position, options) {
        return locations(
          doc,
          position,
          options.includeDeclaration ? "all" : "references",
        );
      },
    }),
    languages.registerHoverProvider(selector, {
      async provideHover(doc, position) {
        const match = await at(doc, position);
        if (!match?.group.definitions.length) return;
        return new Hover(
          cardMarkdown(triggerCard(match.group)),
          range(doc, match.entry),
        );
      },
    }),
    languages.registerRenameProvider(selector, {
      async prepareRename(doc, position) {
        const match = await at(doc, position);
        if (!match) return;
        if (!match.group.definitions.length)
          throw new Error(t("Use Quick Fix to choose an existing trigger ID."));
        if (match.group.definitions.some((entry) => entry.implicit))
          throw new Error(
            t("Give the trigger an explicit ID before renaming it."),
          );
        return { range: range(doc, match.entry), placeholder: match.group.id };
      },
      async provideRenameEdits(doc, position, newName, token) {
        const match = await at(doc, position);
        if (!match || token.isCancellationRequested) return;
        if (doc.uri.scheme !== "spook") checkSectionEdit(doc, match.scope);
        const { text, start } = match.scope;
        const edit = new WorkspaceEdit();
        for (const change of planTriggerRename(
          text,
          doc.offsetAt(position),
          newName,
          start,
        ))
          edit.replace(doc.uri, range(doc, change), change.text);
        return edit;
      },
    }),
    languages.registerCodeActionsProvider(
      selector,
      {
        async provideCodeActions(doc, _selection, request) {
          const issue = request.diagnostics.find(
            (d) =>
              d.source === "Spook" &&
              (d.code === "unknown-trigger-id" ||
                d.code === "disabled-trigger-id"),
          );
          if (!issue) return;
          const match = await at(doc, issue.range.start);
          if (!match || !issue.range.isEqual(range(doc, match.entry))) return;
          if (doc.uri.scheme !== "spook") {
            try {
              checkSectionEdit(doc, match.scope);
            } catch {
              return;
            }
          }
          const source = range(doc, match.entry);
          const actions: CodeAction[] = [];
          for (const group of triggerAlternatives(
            match.scope.groups,
            match.entry,
          )) {
            const label =
              "Change trigger ID from “" +
              display(match.entry.id) +
              "” to “" +
              display(group.id) +
              "”";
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
}

function diagnostics(doc: TextDocument, scopes: Scopes) {
  const issues: Diagnostic[] = [];
  for (const scope of scopes) {
    for (const group of scope.groups.values()) {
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
        if (!group.definitions.length)
          sayMissing(issue, { finds: "trigger_id", id: group.id });
        issues.push(issue);
      }
    }
  }
  return issues;
}
