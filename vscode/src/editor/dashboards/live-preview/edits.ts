import type { Range } from "./check.ts";
import { Refusal } from "./refusal.ts";

export type Edit = Range & { text: string };

export function applyEdits(text: string, edits: readonly Edit[]) {
  let result = "";
  let at = 0;
  for (const edit of edits) {
    result += text.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  return result + text.slice(at);
}

// In order, and what touches becomes one.
export function joined(edits: Edit[]) {
  const result: Edit[] = [];
  for (const edit of [...edits].sort(
    (one, other) => one.start - other.start || one.end - other.end,
  )) {
    const last = result.at(-1);
    if (last && edit.start < last.end) throw new Refusal("unsafe");
    if (last && edit.start === last.end) {
      last.end = edit.end;
      last.text += edit.text;
    } else result.push({ ...edit });
  }
  return result;
}
