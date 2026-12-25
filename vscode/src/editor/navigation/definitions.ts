import {
  type ExtensionContext,
  languages,
  Location,
  Position,
  Range,
  type TextDocument,
  workspace,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import {
  completionPosition,
  documentReference,
} from "../completion/action-position.ts";
import {
  dashboardLocation,
  openDashboards,
} from "../dashboards/dashboard-navigation.ts";
import { dashboardCursor } from "../dashboards/dashboard-position.ts";
import { dashboardLinkAt } from "../dashboards/dashboard-routes.ts";
import {
  type DocumentKind,
  type DocumentRef,
  type EditorAPI,
  entityReference,
} from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";
import { scriptFieldRange } from "../scripts/field-range.ts";
import { directScript } from "../scripts/identities.ts";
import { scriptCallSites } from "../scripts/input-sites.ts";
import { registerVariableTools } from "../variables/variable-tools.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";

function scriptFieldAt(text: string, kind: DocumentKind, offset: number) {
  if (kind === "dashboard" || kind === "scene" || !text.includes("script."))
    return;
  for (const call of scriptCallSites({
    text,
    kind,
    start: 0,
    end: text.length,
  })) {
    const field = call.fields.find(
      ({ start, end }) => start <= offset && offset <= end,
    );
    if (field) return { call, name: field.id };
  }
}

function fieldLocation(target: TextDocument, name: string) {
  const span = scriptFieldRange(target.getText(), name);
  if (!span) return;
  return new Location(
    target.uri,
    new Range(target.positionAt(span.start), target.positionAt(span.end)),
  );
}

export function registerDefinitions(
  context: ExtensionContext,
  api: EditorAPI,
  { lookup, attach }: Pick<DraftFiles, "lookup" | "attach">,
  current: () => Remote | undefined,
  dataFor: (doc: TextDocument) => HomeData | undefined,
) {
  const variableDefinition = registerVariableTools(context, lookup);

  // A renamed entity and a direct action can have different IDs. If either
  // identity is already open, both must identify the same published script.
  function openScript(home: string, entity: string, action: string) {
    let match: TextDocument | undefined;
    for (const doc of workspace.textDocuments) {
      if (doc.isClosed) continue;
      const script = lookup(doc.uri);
      if (script?.home !== home || script.kind !== "script") continue;
      const byEntity = script.ref.id === entity;
      const byKey = "script." + script.key === action;
      if (!byEntity && !byKey) continue;
      if (match || !byEntity || !byKey || script.accessIssue || script.isNew)
        return false;
      match = doc;
    }
    return match;
  }

  return languages.registerDefinitionProvider(
    { scheme: "spook" },
    {
      async provideDefinition(doc, position, token) {
        const draft = lookup(doc.uri);
        const remote = current();
        if (!draft) return;
        const text = doc.getText();
        const offset = doc.offsetAt(position);
        const variable = variableDefinition(doc, position);
        if (variable) return variable;
        const link =
          draft.kind === "dashboard"
            ? dashboardLinkAt(text, offset)
            : undefined;
        const id = link?.split("/")[1];
        if (link && id) {
          const open = openDashboards(draft.home, lookup).get(id);
          if (open) return dashboardLocation(open, id, link);
        }
        if (!remote || draft.home !== remote.home) return;
        const version = doc.version;
        const stale = () =>
          token.isCancellationRequested ||
          remote !== current() ||
          lookup(doc.uri) !== draft ||
          doc.isClosed ||
          doc.version !== version;
        try {
          let ref: DocumentRef;
          const field = scriptFieldAt(text, draft.kind, offset);
          let fieldAction: string | undefined;
          if (field) {
            if (draft.accessIssue || stale()) return;
            const scripts = await dataFor(doc)?.scripts();
            if (!scripts || stale() || draft.accessIssue) return;
            const { action, entity } = field.call;
            fieldAction = entity ? scripts.action(entity) : action;
            if (!fieldAction) return;
            const target = scripts.entity(fieldAction);
            if (!target || (entity && entity !== target)) return;
            const open = openScript(draft.home, target, fieldAction);
            if (open === false) return;
            if (open) return fieldLocation(open, field.name);
            ref = entityReference(target);
          } else if (id) {
            const dashboards = await dataFor(doc)?.dashboard.dashboards();
            if (
              stale() ||
              !dashboards?.some(
                (item) => item.editable && item.path === "/" + id,
              )
            )
              return;
            ref = { kind: "dashboard", id };
          } else {
            const entityId = documentReference(
              text,
              offset,
              draft.kind === "dashboard" ? dashboardCursor : undefined,
            );
            if (!entityId) return;
            const call = (
              draft.kind === "dashboard" ? dashboardCursor : completionPosition
            )(text, offset);
            if (call?.kind === "action") {
              if (!directScript(entityId)) return;
              const entity = (await dataFor(doc)?.scripts())?.entity(entityId);
              if (!entity || stale()) return;
              ref = entityReference(entity);
            } else ref = entityReference(entityId);
          }
          const item = await api.open(draft.home, ref);
          if (stale() || (field && fieldAction !== "script." + item.key))
            return;
          const uri = await attach(draft.home, ref, item);
          if (stale()) return;
          if (field) {
            // An attached document may already contain unpublished field edits.
            const target = await workspace.openTextDocument(uri);
            if (stale()) return;
            const scripts = await dataFor(doc)?.scripts();
            if (
              stale() ||
              draft.accessIssue ||
              target.isClosed ||
              !fieldAction ||
              scripts?.action(ref.id) !== fieldAction ||
              openScript(draft.home, ref.id, fieldAction) !== target
            )
              return;
            return fieldLocation(target, field.name);
          }
          if (link) {
            const target = await workspace.openTextDocument(uri);
            if (!stale()) return dashboardLocation(target, ref.id, link);
            return;
          }
          return new Location(uri, new Position(0, 0));
        } catch {
          // Stale links and unmanaged objects may have no editable definition.
          return;
        }
      },
    },
  );
}
