import { directScript } from "../scripts/identities.ts";
import {
  languages,
  Location,
  Position,
  workspace,
  type ExtensionContext,
  type TextDocument,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import {
  entityReference,
  type DocumentRef,
  type EditorAPI,
} from "../drafts/draft.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";
import type { HomeData } from "../home/home-data.ts";
import {
  dashboardLocation,
  openDashboards,
} from "../dashboards/dashboard-navigation.ts";
import { dashboardCursor } from "../dashboards/dashboard-position.ts";
import { dashboardLinks } from "../dashboards/dashboard-routes.ts";
import {
  completionPosition,
  documentReference,
} from "../completion/action-position.ts";
import { registerVariableTools } from "../variables/variable-tools.ts";

export function registerDefinitions(
  context: ExtensionContext,
  api: EditorAPI,
  { lookup, attach }: Pick<DraftFiles, "lookup" | "attach">,
  current: () => Remote | undefined,
  dataFor: (doc: TextDocument) => HomeData | undefined,
) {
  const variableDefinition = registerVariableTools(context, lookup);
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
            ? dashboardLinks(text).find(
                ({ start, end }) => start <= offset && offset <= end,
              )
            : undefined;
        const id = link?.path.split("/")[1];
        if (link && id) {
          const open = openDashboards(draft.home, lookup).get(id);
          if (open) return dashboardLocation(open, id, link.path);
        }
        if (!remote || draft.home !== remote.home) return;
        const version = doc.version;
        const stale = () =>
          token.isCancellationRequested ||
          remote !== current() ||
          doc.isClosed ||
          doc.version !== version;
        try {
          let ref: DocumentRef;
          if (id) {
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
          if (stale()) return;
          const uri = await attach(draft.home, ref, item);
          if (stale()) return;
          if (link) {
            const target = await workspace.openTextDocument(uri);
            if (!stale()) return dashboardLocation(target, ref.id, link.path);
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
