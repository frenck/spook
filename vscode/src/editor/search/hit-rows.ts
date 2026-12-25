import { type QuickPickItem, QuickPickItemKind, Range } from "vscode";

import { documentFilename } from "../workspace/explorer-model.ts";
import type { SearchFile, SearchResults } from "./home-search.ts";
import type { SearchMatch } from "./search-matches.ts";

type Hit = SearchResults["hits"][number];

export type HitRow = QuickPickItem & { hit?: Hit; again?: boolean };

export function matchRange(match: Pick<SearchMatch, "line" | "start" | "end">) {
  return new Range(match.line, match.start, match.line, match.end);
}

export function hitRows(hits: Hit[]) {
  const rows: HitRow[] = [];
  let previous: SearchFile | undefined;
  for (const hit of hits) {
    const { file, match } = hit;
    if (file !== previous) {
      rows.push({
        label: file.ref.kind + "s / " + documentFilename(file.ref),
        kind: QuickPickItemKind.Separator,
      });
      previous = file;
    }
    rows.push({
      label: match.preview,
      description: file.ref.id + " · " + (match.line + 1),
      hit,
    });
  }
  return rows;
}
