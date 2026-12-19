import {
  Location,
  Position,
  Range,
  workspace,
  type TextDocument,
  type Uri,
} from "vscode";
import { dashboardRoutes } from "./dashboard-routes.ts";
import type { Draft } from "../drafts/draft.ts";

// A second tab may have unsaved view names. Read those buffers in place,
// without opening every dashboard on the home for each completion.
export function openDashboards(
  home: string,
  lookup: (uri: Uri) => Draft | undefined,
) {
  const documents = new Map<string, TextDocument>();
  for (const doc of workspace.textDocuments) {
    if (doc.uri.scheme !== "spook" || doc.isClosed) continue;
    const draft = lookup(doc.uri);
    if (
      draft?.kind === "dashboard" &&
      draft.home === home &&
      !draft.isNew &&
      !draft.accessIssue
    )
      documents.set(draft.ref.id, doc);
  }
  return documents;
}

export function openRoutes(
  home: string,
  lookup: (uri: Uri) => Draft | undefined,
) {
  return [...openDashboards(home, lookup)].flatMap(([id, doc]) =>
    dashboardRoutes(doc.getText(), id),
  );
}

export function dashboardLocation(doc: TextDocument, id: string, path: string) {
  if (path === "/" + id) return new Location(doc.uri, new Position(0, 0));
  const route = dashboardRoutes(doc.getText(), id).find(
    (route) => route.path === path,
  );
  if (route)
    return new Location(
      doc.uri,
      new Range(doc.positionAt(route.start), doc.positionAt(route.end)),
    );
}
