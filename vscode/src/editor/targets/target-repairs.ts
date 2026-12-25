import { compareText, t } from "../../i18n.ts";
import { parseDocument } from "yaml";
import { documentSections } from "../configuration/sections.ts";
import { templateFlows } from "../configuration/template-flows.ts";
import { referenceTags } from "../configuration/tags.ts";
import { optionItem } from "../completion/completion-items.ts";
import { parseDraft, type DocumentKind } from "../drafts/draft.ts";
import {
  configurationTargets,
  targetReferences,
  validTargetId,
  type TargetReference,
} from "./target-references.ts";
import type { Match } from "./entity-filter.ts";
import type { Target } from "./target-registry.ts";

// Compare adjacent characters in linear time per candidate, even on large homes.
function pairs(id: string) {
  const name = " " + id.slice(id.indexOf(".") + 1).toLowerCase() + " ";
  const result = new Set<string>();
  for (let i = 1; i < name.length; i++) result.add(name.slice(i - 1, i + 1));
  return result;
}

function likenessOf(one: Set<string>, other: Set<string>) {
  let common = 0;
  for (const pair of one) if (other.has(pair)) common++;
  return (2 * common) / (one.size + other.size);
}

// Whether one ID is likely what somebody meant with the other: almost the same
// name in the same domain, or the same name in another one.
export function resembles(id: string, other: string) {
  const [domain, name] = id.split(".");
  const [otherDomain, otherName] = other.split(".");
  return (
    name === otherName ||
    (domain === otherDomain && likenessOf(pairs(id), pairs(other)) >= 0.5)
  );
}

// What is known about the place that needs a replacement, apart from its ID.
export type Hints = {
  renamed?: string;
  // Whether a target is what the YAML around the reference takes.
  fits?: (id: string) => Match | undefined;
  // Entities of a device or place that was chosen in the same document.
  near?: ReadonlySet<string>;
  deviceClass?: (id: string) => string | undefined;
};

export type RankedTarget = {
  target: Target;
  best: boolean;
  misfit: boolean;
};

function priorityOf(id: string, domain: string, renamed?: string, fit?: Match) {
  if (id === renamed) return 3;
  if (fit === "no") return 0;
  if (domain && id.startsWith(domain)) return 2;
  return fit === "yes" ? 1 : 0;
}

export function repairOptions(
  ref: Pick<TargetReference, "kind" | "id">,
  targets: Target[],
  { renamed, fits, near, deviceClass }: Hints = {},
): RankedTarget[] {
  const original = pairs(ref.id);
  const words = new Set(ref.id.split(/[._]/));
  const domain = ref.kind === "entity" ? ref.id.split(".")[0] + "." : "";
  return targets
    .filter(
      ({ id, disabled }) =>
        !disabled && id !== ref.id && validTargetId(ref.kind, id),
    )
    .map((target) => {
      // The ID of a device is random, so looking alike means nothing there.
      let likeness =
        ref.kind === "device" ? 0 : likenessOf(pairs(target.id), original);
      // Belonging to what was chosen says more than any likeness.
      if (near?.has(target.id)) likeness += 1.2;
      const type = deviceClass?.(target.id);
      if (type?.split("_").every((word) => words.has(word))) likeness += 0.2;
      const fit = fits?.(target.id);
      const priority = priorityOf(target.id, domain, renamed, fit);
      return {
        target,
        priority,
        likeness,
        best: priority > 0,
        misfit: fit === "no",
      };
    })
    .sort(
      (a, b) =>
        b.priority - a.priority ||
        Number(a.misfit) - Number(b.misfit) ||
        b.likeness - a.likeness ||
        (ref.kind === "device" &&
          compareText(
            a.target.name ?? a.target.id,
            b.target.name ?? b.target.id,
          )) ||
        compareText(a.target.id, b.target.id),
    )
    .map(({ target, best, misfit }) => ({ target, best, misfit }));
}

// What a linked file holds depends on where it is included. Without its area,
// what template blocks do is not looked at.
type LinkedDocument = { domain?: string; area?: string };
export type TargetDocument = DocumentKind | LinkedDocument;

export function linkedTargets(text: string, { domain, area }: LinkedDocument) {
  const doc = { version: 0, getText: () => text };
  return configurationTargets([
    ...documentSections(doc, domain),
    ...templateFlows(doc, area),
  ]);
}

export function repairEdits(
  text: string,
  kind: TargetDocument,
  refs: TargetReference[],
  replacement: string,
  // Every target in this text, for whoever has read it already.
  scanned = typeof kind === "string"
    ? targetReferences(text, kind)
    : linkedTargets(text, kind),
) {
  const first = refs[0];
  if (
    !first ||
    !validTargetId(first.kind, replacement) ||
    replacement === first.id
  )
    throw new Error(t("Choose a different target of the same kind."));

  // A stale selection could now point at an identical string in a comment or alias.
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
    const value = replacementText(text, start, replacement);
    edits.push({ start, end, text: value });
    updated += text.slice(previous, start) + value;
    previous = end;
  }
  updated += text.slice(previous);
  checkReplaceable(updated, kind);
  return edits;
}

// Keep the quotes somebody wrote, and add them where YAML needs them.
export function replacementText(text: string, start: number, id: string) {
  const quote = text[start - 1];
  return (
    optionItem({ value: id }, quote === "'" || quote === '"' ? quote : "")
      .insertText ?? JSON.stringify(id)
  );
}

export function checkReplaceable(text: string, kind: TargetDocument) {
  if (typeof kind === "string") {
    parseDraft(text, kind);
    return;
  }
  const doc = parseDocument(text, {
    stringKeys: true,
    customTags: referenceTags,
    logLevel: "error",
  });
  if (doc.errors.length || doc.warnings.length)
    throw new Error(t("Check the YAML before replacing targets."));
}
