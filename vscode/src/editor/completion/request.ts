import type { CancellationToken, Position, Range, TextDocument } from "vscode";

import type { DocumentKind } from "../drafts/draft.ts";
import { rangeOf } from "../yaml/ranges.ts";
import type { Span } from "../yaml/spans.ts";
import type { CompletionSource, ResolveSource } from "./source.ts";

// A question of VS Code about one place in a document.
export type SourceRequest = {
  doc: TextDocument;
  position: Position;
  source: CompletionSource;
  // From the start of the text of the source.
  offset: number;
  range(span: Span): Range;
  stale(): boolean;
};

// The same in something of which the kind is known.
export type DraftRequest = SourceRequest & { kind: DocumentKind };

export async function requestAt(
  resolve: ResolveSource,
  doc: TextDocument,
  position: Position,
  token: CancellationToken,
): Promise<SourceRequest | undefined> {
  const cursor = doc.offsetAt(position);
  const source = await resolve(doc, cursor);
  if (!source) return;
  const stale = () => token.isCancellationRequested || !source.current();
  if (stale()) return;

  const { start } = source;
  return {
    doc,
    position,
    source,
    offset: cursor - start,
    range: (span) => rangeOf(doc, span, start),
    stale,
  };
}
