import type { Edit } from "../../yaml/spans.ts";
import { Refusal } from "./refusal.ts";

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
