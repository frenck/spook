import { lineStart } from "./lines.ts";

// A part of a text, counted from its start.
export type Span = { start: number; end: number };
export type Edit = Span & { text: string };

export function column(text: string, offset: number) {
  return offset - lineStart(text, offset);
}
