import type { TextDocument, Uri } from "vscode";
import type { parseDocument } from "yaml";

import type { draftRoutes } from "../dashboards/dashboard-navigation.ts";
import { dashboardCursor } from "../dashboards/dashboard-position.ts";
import type { Draft } from "../drafts/draft.ts";
import { automationPosition, platformPosition } from "./platform-position.ts";
import type { CompletionSource } from "./source.ts";

export type ReferencePosition = ReturnType<typeof referencePositions>;

// What belongs at the cursor: an action, an entity, a field, a view, with what
// is needed to suggest or explain it.
export function referencePositions(
  lookup: (uri: Uri) => Draft | undefined,
  navigation?: ReturnType<typeof draftRoutes>,
) {
  return async (
    doc: TextDocument,
    source: CompletionSource,
    offset: number,
    original?: ReturnType<typeof parseDocument>,
  ) => {
    const { text, kind, data } = source;
    if (!data && kind !== "dashboard")
      return kind === "automation" ? platformPosition(text, offset) : undefined;
    const span =
      kind === "dashboard"
        ? dashboardCursor(text, offset, original)
        : kind
          ? automationPosition(text, offset, original)
          : undefined;
    if (span?.kind === "theme")
      return { ...span, themes: source.dashboardThemes };
    if (span?.kind === "navigation") {
      if (source.dashboardRoutes)
        return {
          ...span,
          routes: source.dashboardRoutes(),
          overrides: source.dashboardOverrides,
        };
      const draft = lookup(doc.uri);
      if (!draft || !navigation) return;
      const views = await navigation.views(draft.home);
      if (!views) return;
      return { ...span, ...views };
    }
    return span;
  };
}
