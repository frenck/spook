import { isMap, isScalar, parseDocument } from "yaml";
import type { DocumentKind } from "../../drafts/draft.ts";
import { scanTargets } from "../../targets/target-references.ts";
import { entityUses } from "../entity-at.ts";
import type { Focus } from "./relationships.ts";

export type EvidenceRange = { start: number; end: number };

// Where a consumer literally names the focus. Only the readers that already
// decide what counts as a reference are trusted: targets, direct script calls
// and literal Jinja reads. Anything they cannot place, or YAML they refuse,
// yields nothing rather than a guess.
export function evidenceRanges(
  kind: DocumentKind,
  text: string,
  target: Focus,
  scriptAction?: string | null,
): EvidenceRange[] {
  if (kind === "scene" && target.kind === "entity") {
    const doc = parseDocument(text, { logLevel: "error" });
    if (doc.errors.length || doc.warnings.length || !isMap(doc.contents))
      return [];
    const members = doc.contents.get("entities", true);
    if (!isMap(members)) return [];
    for (const { key } of members.items) {
      if (!isScalar(key) || key.value !== target.id || !key.range) continue;
      const start =
        key.range[0] +
        Number(key.type === "QUOTE_SINGLE" || key.type === "QUOTE_DOUBLE");
      const end = start + target.id.length;
      if (text.slice(start, end) === target.id) return [{ start, end }];
    }
    return [];
  }
  const found: (EvidenceRange & { id: string; call?: true })[] | undefined =
    target.kind === "entity"
      ? entityUses(text, kind)?.map(({ id, start, call }) => ({
          id,
          start,
          end: start + id.length,
          call,
        }))
      : scanTargets(text, kind, true)?.filter(({ kind }) => kind === "device");
  if (!found) return [];

  // A script that was renamed is still called by its key. Another script can
  // have the entity ID as its key by now.
  const called = scriptAction === undefined ? target.id : scriptAction;
  const ranges = new Map<number, EvidenceRange>();
  for (const { id, start, end, call } of found) {
    // The readers already check this, but a range that does not cover the ID
    // itself would point the user at the wrong text.
    if (id !== (call ? called : target.id) || text.slice(start, end) !== id)
      continue;
    ranges.set(start, { start, end });
  }

  return [...ranges.values()].sort((a, b) => a.start - b.start);
}
