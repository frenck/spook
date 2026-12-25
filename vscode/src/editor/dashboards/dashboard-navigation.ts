import {
  Location,
  Position,
  type TextDocument,
  type Uri,
  workspace,
} from "vscode";

import type { Draft } from "../drafts/draft.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";
import { rangeOf } from "../yaml/ranges.ts";
import { dashboardRoutes, type Route } from "./dashboard-routes.ts";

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

// Whether the same dashboards are open, in the same documents.
export function sameDashboards(
  before: Map<string, TextDocument>,
  now: Map<string, TextDocument>,
) {
  return (
    before.size === now.size &&
    [...before].every(([id, doc]) => now.get(id) === doc)
  );
}

// In the index of a project, the dashboard itself is the route at the very
// start of its file.
export function indexedDashboardId(
  routes: readonly (Route & { file: string })[],
  file: string,
) {
  return routes
    .find((row) => row.file === file && row.start === 0 && row.end === 0)
    ?.path.slice(1);
}

// Keep only view summaries between keystrokes. Closed drafts can add or
// remove destinations just like dirty editors, including while offline.
export function draftRoutes({
  lookup,
  dashboardCopies,
  onDraftChange,
}: Pick<DraftFiles, "lookup" | "dashboardCopies" | "onDraftChange">) {
  async function closed(
    home: string,
    skip: Set<string>,
    current: () => boolean,
  ) {
    const copies = await dashboardCopies(home, skip, current);
    const routes: Route[] = [];
    for (const [id, text] of copies)
      if (text) routes.push(...dashboardRoutes(text, id));
    return { routes, ids: [...copies.keys()] };
  }
  let cache:
    | {
        home: string;
        skip: Set<string>;
        expires: number;
        result: ReturnType<typeof closed>;
      }
    | undefined;
  const invalidate = () => {
    cache = undefined;
  };
  const subscription = onDraftChange(invalidate);
  return {
    dispose() {
      invalidate();
      subscription.dispose();
    },
    async views(home: string) {
      const docs = openDashboards(home, lookup);
      const previous = cache;
      if (
        !previous ||
        previous.home !== home ||
        previous.expires <= Date.now() ||
        previous.skip.size !== docs.size ||
        [...docs.keys()].some((id) => !previous.skip.has(id))
      ) {
        const skip = new Set(docs.keys());
        cache = {
          home,
          skip,
          expires: Date.now() + 15000,
          result: Promise.resolve().then(() =>
            closed(home, skip, () => cache?.skip === skip),
          ),
        };
      }
      const pending = cache;
      if (!pending) return;
      const copies = await pending.result.catch(() => undefined);
      if (!copies) {
        if (pending === cache) invalidate();
        return;
      }
      if (pending !== cache) return;
      if (!sameDashboards(docs, openDashboards(home, lookup))) return;
      const overrides = new Set(
        [...docs.keys(), ...copies.ids].map((id) => "/" + id),
      );
      const routes = [...docs].flatMap(([id, doc]) =>
        dashboardRoutes(doc.getText(), id),
      );
      return { routes: routes.concat(copies.routes), overrides };
    },
  };
}

export function dashboardLocation(doc: TextDocument, id: string, path: string) {
  if (path === "/" + id) return new Location(doc.uri, new Position(0, 0));
  const route = dashboardRoutes(doc.getText(), id).find(
    (route) => route.path === path,
  );
  if (route) return new Location(doc.uri, rangeOf(doc, route));
}
