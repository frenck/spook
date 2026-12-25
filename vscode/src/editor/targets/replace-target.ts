import {
  type TextDocument,
  type Uri,
  window,
  workspace,
  WorkspaceEdit,
} from "vscode";

import { countText, t } from "../../i18n.ts";
import { inProtectedYaml } from "../configuration/sections.ts";
import type { HomeData } from "../home/home-data.ts";
import { rangeOf } from "../yaml/ranges.ts";
import type { Edit } from "../yaml/spans.ts";
import { catalogsFor, fitsWhereUsed } from "./missing/fits.ts";
import { independent } from "./missing/items.ts";
import { placesOf } from "./missing/uses.ts";
import {
  availableReplacement,
  type EntityRenames,
  type Inventory,
  needsRepair,
  targetIssues,
} from "./target-health.ts";
import { pickReplacement } from "./target-picker.ts";
import type { TargetReference } from "./target-references.ts";
import { repairEdits } from "./target-repairs.ts";
import type { TargetSource } from "./target-source.ts";

// A rename that was offered in one home is not one in the next. The arguments
// of a command hold no home, so they hold its number.
export class HomeSessions {
  private readonly numbers = new WeakMap<HomeData, number>();
  private last = 0;

  numberOf(data: HomeData) {
    const number = this.numbers.get(data) ?? ++this.last;
    this.numbers.set(data, number);
    return number;
  }

  isStill(data: HomeData, number: number) {
    return this.numbers.get(data) === number;
  }
}

type Rename = {
  id: string;
  session: number;
  history: boolean;
  review?: boolean;
};

export type Replacement = Rename | { review: true };

// The home can change while the list of replacements is open. The chosen one
// has to be there still, and what it replaces has to be missing still.
function checkReplacement(
  latest: Inventory | undefined,
  ref: TargetReference,
  picked: string,
  { isRename, renames }: { isRename: boolean; renames?: EntityRenames },
) {
  if (!latest || !availableReplacement(latest, ref.kind, picked))
    throw new Error(
      t("The selected target is no longer available. Choose again."),
    );
  const issue = targetIssues([ref], latest, renames)[0];
  if (isRename && issue?.renamedTo !== picked)
    throw new Error(
      t("The rename changed. Check the current entity ID and try again."),
    );
  if (!issue || !needsRepair(issue))
    throw new Error(t("This target is now available. No repair is needed."));
}

function replacementEdit(
  doc: TextDocument,
  id: string,
  replacement: string,
  edits: Edit[],
  review: boolean,
) {
  const count =
    edits.length > 1
      ? " · " + countText(edits.length, "{0} occurrence", "{0} occurrences")
      : "";
  const metadata = review
    ? { label: `${id} → ${replacement}` + count, needsConfirmation: true }
    : undefined;
  const edit = new WorkspaceEdit();
  for (const change of edits)
    edit.replace(doc.uri, rangeOf(doc, change), change.text, metadata);
  return edit;
}

type TargetFix = {
  uri: Uri;
  version: number;
  ref: TargetReference;
  // Every place in the file, not only this one.
  all: boolean;
  choice?: Replacement;
};

type Targets = {
  resolve: (doc: TextDocument) => Promise<TargetSource | undefined>;
  renames: () => EntityRenames;
  sessions: HomeSessions;
};

export async function replaceTarget(
  { resolve, renames, sessions }: Targets,
  { uri, version, ref, all, choice }: TargetFix,
) {
  const rename = choice && "id" in choice ? choice : undefined;

  // What the fix was offered for has to be there still.
  const doc = window.activeTextEditor?.document;
  if (!doc || doc.uri.toString() !== uri.toString() || doc.version !== version)
    return;
  const source = await resolve(doc);
  if (!source || !source.current() || doc.version !== version) return;
  const { data, kind } = source;
  const same = (item: TargetReference) =>
    item.start === ref.start &&
    item.end === ref.end &&
    item.kind === ref.kind &&
    item.id === ref.id;
  const template = !!source.templates?.some(same);
  // In a template only a rename can be filled in, one place at a time.
  if (template && (!rename || all)) return;
  if (!template && !source.refs.some(same)) return;
  if (rename && !sessions.isStill(data, rename.session)) return;

  const text = doc.getText();
  // One fix on a line never changes the actions that reuse that line.
  if (inProtectedYaml(doc, ref.start, ref.end))
    throw new Error(t("Edit anchored or tagged YAML manually."));
  const refs = all
    ? independent(doc, source).refs.filter(
        (other) => other.id === ref.id && other.kind === ref.kind,
      )
    : [ref];
  const check = () => {
    if (
      !source.current() ||
      source.busy?.() ||
      doc.version !== version ||
      window.activeTextEditor?.document !== doc
    )
      throw new Error(
        t("The document or connection changed. Choose the target again."),
      );
  };

  check();
  const inventory = await data.inventory();
  check();
  if (!inventory) throw new Error(t("Could not verify the current targets."));
  const original = targetIssues([ref], inventory, renames())[0];
  if (!original || !needsRepair(original))
    throw new Error(t("This target is now available. No repair is needed."));
  const renamed = original.renamedTo;
  const history =
    rename?.history ||
    (ref.kind === "entity" && !!inventory.registry.renamedEntity(ref.id));

  async function pick(inventory: Inventory) {
    const places = placesOf(text, kind, source?.sections);
    const catalogs = await catalogsFor(data, places);
    check();
    return pickReplacement(
      inventory,
      ref,
      refs.length === 1
        ? t("This occurrence")
        : countText(
            refs.length,
            "{0} occurrence in this file",
            "{0} occurrences in this file",
          ),
      {
        renamed,
        fits: fitsWhereUsed(
          { kind: ref.kind, refs },
          places,
          catalogs,
          inventory,
        ),
      },
    );
  }
  const picked = rename ?? (await pick(inventory));
  if (!picked) return;
  check();

  // The picker can outlive a registry update.
  data.invalidateTargets();
  const latest = await data.inventory();
  check();
  checkReplacement(latest, ref, picked.id, {
    isRename: !!rename || renamed === picked.id,
    renames: history ? undefined : renames(),
  });
  if (template && text.slice(ref.start, ref.end) !== ref.id) return;
  const edits = template
    ? [{ start: ref.start, end: ref.end, text: picked.id }]
    : repairEdits(text, kind, refs, picked.id, source.refs);
  const review = edits.length > 1 || !!choice?.review;
  const edit = replacementEdit(doc, ref.id, picked.id, edits, review);
  // Dismissing the native preview also returns false.
  if (!(await workspace.applyEdit(edit)) && !review)
    throw new Error(t("Could not replace the target."));
}
