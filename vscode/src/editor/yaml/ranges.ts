import { Range, type TextDocument } from "vscode";

import type { Span } from "./spans.ts";

// A section of a file counts from where it starts itself, which is `from`.
export function rangeOf(doc: TextDocument, { start, end }: Span, from = 0) {
  return new Range(doc.positionAt(from + start), doc.positionAt(from + end));
}
