import { Range, type TextDocument } from "vscode";

import type { Span } from "./spans.ts";

export function rangeOf(doc: TextDocument, { start, end }: Span) {
  return new Range(doc.positionAt(start), doc.positionAt(end));
}
