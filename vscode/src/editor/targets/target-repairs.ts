import { compareText, t } from "../../i18n.ts";
import { parseDocument } from "yaml";
import { sections } from "../configuration/sections.ts";
import { referenceTags } from "../configuration/tags.ts";
import { optionItem } from "../completion/completion-items.ts";
import { parseDraft, type DocumentKind } from "../drafts/draft.ts";
import {
  configurationTargets,
  targetReferences,
  validTargetId,
  type TargetReference,
} from "./target-references.ts";
import type { Target } from "./target-registry.ts";

// Compare adjacent characters in linear time per candidate, even on large homes.
function pairs(id: string) {
  const name = " " + id.slice(id.indexOf(".") + 1).toLowerCase() + " ";
  const result = new Set<string>();
  for (let i = 1; i < name.length; i++) result.add(name.slice(i - 1, i + 1));
  return result;
}

export function repairOptions(
  ref: TargetReference,
  targets: Target[],
  renamed?: string,
): Target[] {
  const original = pairs(ref.id);
  const domain = ref.kind === "entity" ? ref.id.split(".")[0] + "." : "";
  return targets
    .filter(
      ({ id, disabled }) =>
        !disabled && id !== ref.id && validTargetId(ref.kind, id),
    )
    .map((target) => {
      const candidate = pairs(target.id);
      let common = 0;
      for (const pair of candidate) if (original.has(pair)) common++;
      return {
        target,
        priority:
          target.id === renamed ? 2 : target.id.startsWith(domain) ? 1 : 0,
        similarity: (2 * common) / (original.size + candidate.size),
      };
    })
    .sort(
      (a, b) =>
        b.priority - a.priority ||
        b.similarity - a.similarity ||
        compareText(a.target.id, b.target.id),
    )
    .map(({ target }) => target);
}

export type TargetDocument = DocumentKind | { domain?: string };

export function repairEdits(
  text: string,
  kind: TargetDocument,
  refs: TargetReference[],
  replacement: string,
) {
  const first = refs[0];
  if (
    !first ||
    !validTargetId(first.kind, replacement) ||
    replacement === first.id
  )
    throw new Error(t("Choose a different target of the same kind."));

  // A stale selection could now point at an identical string in a comment or alias.
  const scanned =
    typeof kind === "string"
      ? targetReferences(text, kind)
      : configurationTargets(sections(text, kind.domain));
  const current = new Map(scanned.map((ref) => [ref.start, ref]));
  const edits = [];
  let previous = 0;
  let updated = "";
  for (const { start, end, id, kind: targetKind } of [...refs].sort(
    (a, b) => a.start - b.start,
  )) {
    const actual = current.get(start);
    if (
      start < previous ||
      id !== first.id ||
      targetKind !== first.kind ||
      actual?.kind !== targetKind ||
      actual.end !== end ||
      actual.id !== id ||
      text.slice(start, end) !== id
    )
      throw new Error(t("The target changed. Choose the reference again."));
    const quote = text[start - 1];
    const value =
      optionItem(
        { value: replacement },
        quote === "'" || quote === '"' ? quote : "",
      ).insertText ?? JSON.stringify(replacement);
    edits.push({ start, end, text: value });
    updated += text.slice(previous, start) + value;
    previous = end;
  }
  updated += text.slice(previous);
  if (typeof kind === "string") parseDraft(updated, kind);
  else {
    const doc = parseDocument(updated, {
      stringKeys: true,
      customTags: referenceTags,
      logLevel: "error",
    });
    if (doc.errors.length || doc.warnings.length)
      throw new Error(t("Check the YAML before replacing targets."));
  }
  return edits;
}
