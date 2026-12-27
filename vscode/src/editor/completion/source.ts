import type { Range, TextDocument } from "vscode";

import type { Theme } from "../dashboards/dashboard-data.ts";
import type { Route } from "../dashboards/dashboard-routes.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";

// Positions inside one automation or script are relative to its YAML slice.
// Only translate to document coordinates at the VS Code boundary.
export type CompletionSource = {
  text: string;
  start: number;
  kind?: DocumentKind;
  templateEntity?: ReturnType<
    typeof import("../variables/template-entities.ts").templateEntityScope
  >;
  templateFlow?: boolean;
  // The text is a template itself, without YAML around it.
  jinja?: boolean;
  // Values to try with, for the names that only a run has.
  samples?: Record<string, unknown>;
  blueprintInput?: boolean;
  data?: HomeData;
  dashboardThemes?: readonly Theme[];
  dashboardRoutes?: () => Route[];
  dashboardOverrides?: ReadonlySet<string>;
  readScript?: (action: string) => Promise<Record<string, unknown> | undefined>;
  readBlueprint?: (path: string) => Promise<string | undefined>;
  // Linked files can contain several sections. The index uses file offsets.
  documentEntities?: () => { start: number; id: string }[];
  blueprintEntities?: () => { start: number; id: string }[];
  current: () => boolean;
};

export type ResolveSource = (
  doc: TextDocument,
  offset: number,
) => Promise<CompletionSource | undefined>;

export const yamlSelector = [
  { scheme: "spook" },
  { pattern: "**/*.{yaml,yml}" },
];

// The selection of an editor, as a place in the text of the source. Whole lines
// end at the start of the next one, which is not selected.
export function selectedSpan(
  doc: TextDocument,
  selection: Range,
  source: CompletionSource,
) {
  const picked = doc.getText(selection);
  const start = doc.offsetAt(selection.start) - source.start;
  if (!picked.trim()) return { from: start, to: start };
  return {
    from: start + picked.search(/\S/),
    to: start + picked.trimEnd().length,
  };
}
