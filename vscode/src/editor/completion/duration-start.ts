import type { DocumentKind } from "../drafts/draft.ts";
import { lineStart } from "../yaml/lines.ts";
import { builtInUnits, durationPosition } from "./duration.ts";

// Probe a first unit beneath a bare key, using the same owner checks as
// completion inside an existing duration. A quoted probe value prevents
// an indented scalar on a later line from becoming part of the probe.
export function durationStart(
  text: string,
  offset: number,
  kind: DocumentKind,
) {
  if (kind === "dashboard" || offset < 0 || offset > text.length) return;
  const line = lineStart(text, offset);
  const before = /^( *(?:- +)*)(delay|timeout|for): *$/.exec(
    text.slice(line, offset),
  );
  const after = /^ *(?=\r?\n|$)/.exec(text.slice(offset));
  if (!before || !after) return;
  const start = line + before[1].length + before[2].length + 1;
  const end = offset + after[0].length;
  const indent = " ".repeat(before[1].length + 2);
  const prefix = text.slice(0, start) + "\n" + indent;
  const position = durationPosition(
    prefix + "unit: ''" + text.slice(end),
    prefix.length,
    kind,
  );
  if (!position || position.existing.length || position.field !== before[2])
    return;
  const units = builtInUnits(position);
  if (!units?.length) return;
  return { start, end, indent, units };
}
