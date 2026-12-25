import {
  type CancellationToken,
  CodeAction,
  type CodeActionContext,
  CodeActionKind,
  CodeActionTriggerKind,
  commands,
  type Diagnostic,
  Disposable,
  languages,
  Range,
  type TextDocument,
  type Uri,
  window,
  workspace,
  WorkspaceEdit,
} from "vscode";

import { countText, t } from "../../i18n.ts";
import { yamlSelector } from "../completion/source.ts";
import { inProtectedYaml, type Section } from "../configuration/sections.ts";
import type { OfferHelper } from "../helpers/create.ts";
import type { HomeData } from "../home/home-data.ts";
import { catalogsFor, fitsWhereUsed } from "./missing/fits.ts";
import { independent, missingItems } from "./missing/items.ts";
import { placesOf } from "./missing/uses.ts";
import {
  availableReplacement,
  type EntityRenames,
  type Inventory,
  needsRepair,
  replacements,
  targetIssues,
} from "./target-health.ts";
import { pickReplacement } from "./target-picker.ts";
import { type TargetReference } from "./target-references.ts";
import { repairEdits, type TargetDocument } from "./target-repairs.ts";
import type { TextEdit } from "./text-edits.ts";

export type TargetSource = {
  kind: TargetDocument;
  data: HomeData;
  refs: TargetReference[];
  templates?: TargetReference[];
  // The automations and scripts in a linked file.
  sections?: Section[];
  // Somebody ignored this one. It is still missing.
  ignored?: (ref: Pick<TargetReference, "kind" | "id">) => boolean;
  current: () => boolean;
  busy?: () => boolean;
};

type Rename = {
  id: string;
  session: number;
  history: boolean;
  review?: boolean;
};

type Replacement = Rename | { review: true };

// The home can change while somebody chooses. What they picked has to be there
// still, and what it replaces has to be missing still.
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
  edits: TextEdit[],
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
  for (const { start, end, text } of edits)
    edit.replace(
      doc.uri,
      new Range(doc.positionAt(start), doc.positionAt(end)),
      text,
      metadata,
    );
  return edit;
}

function quickFix(title: string, command: string, args: unknown[]) {
  const action = new CodeAction(title, CodeActionKind.QuickFix);
  action.command = { title, command, arguments: args };
  return action;
}

function marksRename({ source, code }: Diagnostic, template: boolean) {
  return (
    (source === "Spook" && code === "target.renamed") ||
    (template && source === "Spook templates" && code === "template.renamed")
  );
}

function marksTarget({ source, code }: Diagnostic) {
  return (
    (source === "Spook" && String(code).startsWith("target.")) ||
    // The home itself marks what a template reads and does not have. That
    // gets no code of its own.
    (source === "Spook templates" && (!code || code === "template.renamed"))
  );
}

export function registerTargetFixes(
  resolve: (doc: TextDocument) => Promise<TargetSource | undefined>,
  renames: () => EntityRenames,
  offerHelper?: OfferHelper,
) {
  const sessions = new WeakMap<HomeData, number>();
  let nextSession = 0;

  async function replace(
    uri: Uri,
    version: number,
    ref: TargetReference,
    all: boolean,
    choice?: Replacement,
  ) {
    const rename = choice && "id" in choice ? choice : undefined;

    // What the fix was offered for has to be there still.
    const doc = window.activeTextEditor?.document;
    if (
      !doc ||
      doc.uri.toString() !== uri.toString() ||
      doc.version !== version
    )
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
    if (rename && sessions.get(data) !== rename.session) return;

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
      (ref.kind === "entity" && !!inventory.registry.renamedEntity?.(ref.id));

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

  // The target in the selection that this home does not have, or not anymore.
  async function brokenTarget(
    doc: TextDocument,
    range: Range,
    token: CancellationToken,
  ) {
    const source = await resolve(doc);
    if (
      !source?.data.supportsTargets ||
      !source.current() ||
      token.isCancellationRequested
    )
      return;
    const version = doc.version;
    const start = doc.offsetAt(range.start);
    const end = doc.offsetAt(range.end);
    const overlaps = (item: TargetReference) =>
      item.start <= end && item.end >= start;
    const template = source.templates?.find(overlaps);
    const ref = template ?? source.refs.find(overlaps);
    if (!ref) return;

    const inventory = await source.data.inventory().catch(() => undefined);
    if (
      !inventory ||
      doc.isClosed ||
      token.isCancellationRequested ||
      version !== doc.version ||
      !source.current()
    )
      return;
    const issue = targetIssues([ref], inventory, renames())[0];
    if (!issue || !needsRepair(issue)) return;
    return { source, version, ref, template: !!template, inventory, issue };
  }

  function fixesFor(
    doc: TextDocument,
    {
      source,
      version,
      ref,
      template,
      inventory,
      issue,
    }: NonNullable<Awaited<ReturnType<typeof brokenTarget>>>,
    { diagnostics, triggerKind }: CodeActionContext,
  ) {
    const { data } = source;
    const { renamedTo } = issue;
    const fix = (title: string, all: boolean, choice?: Replacement) =>
      quickFix(title, "spook.replaceTarget", [
        doc.uri,
        version,
        ref,
        all,
        choice,
      ]);

    const actions = template ? [] : [fix(t("Replace {0}…", ref.id), false)];
    if (
      renamedTo &&
      renamedTo !== ref.id &&
      !inventory.registry.lookup("entity", renamedTo)?.disabled
    ) {
      const session = sessions.get(data) ?? ++nextSession;
      sessions.set(data, session);
      // Show both IDs and highlight the literal. An eager CodeAction.edit
      // would run before the command can recheck the rename.
      const rename = {
        id: renamedTo,
        session,
        history: !!inventory.registry.renamedEntity?.(ref.id),
      };
      const direct = fix(
        t("Use {0} instead of {1}", renamedTo, ref.id),
        false,
        rename,
      );
      const preview = fix(
        t("Review replacing {0} with {1}…", ref.id, renamedTo),
        false,
        { ...rename, review: true },
      );
      direct.diagnostics = preview.diagnostics = diagnostics.filter(
        (item) =>
          marksRename(item, template) &&
          doc.offsetAt(item.range.start) === ref.start &&
          doc.offsetAt(item.range.end) === ref.end,
      );
      direct.isPreferred = true;
      actions.unshift(direct, preview);
    } else if (!template && triggerKind === CodeActionTriggerKind.Invoke) {
      actions.push(
        fix(t("Review a replacement for {0}…", ref.id), false, {
          review: true,
        }),
      );
    }

    const helper =
      ref.kind === "entity" && issue.status === "missing" && !renamedTo
        ? offerHelper?.(ref.id, replacements(inventory, "entity"))
        : undefined;
    if (helper?.first) actions.unshift(helper.action);
    else if (helper) actions.push(helper.action);

    const editable = independent(doc, source);
    const missing =
      issue.status === "missing"
        ? missingItems(editable, inventory, renames()).length
        : 0;
    if (missing > 1)
      actions.push(
        quickFix(
          countText(
            missing,
            "Replace {0} Missing Item…",
            "Replace {0} Missing Items…",
          ),
          "spook.replaceMissing",
          [doc.uri],
        ),
      );
    if (template) return actions;

    const count = editable.refs.filter(
      (item) => item.kind === ref.kind && item.id === ref.id,
    ).length;
    if (count > 1)
      actions.push(
        fix(
          t(
            "Review replacing all {0} occurrences of {1} in this file…",
            count,
            ref.id,
          ),
          true,
        ),
      );
    actions.push(
      quickFix(
        t("Review replacements across files…"),
        "spook.replaceAcrossFiles",
        [doc.uri, version, ref.start],
      ),
    );
    return actions;
  }

  return Disposable.from(
    commands.registerCommand(
      "spook.replaceTarget",
      async (
        uri: Uri,
        version: number,
        ref: TargetReference,
        all: boolean,
        choice?: Replacement,
      ) => {
        try {
          await replace(uri, version, ref, all, choice);
        } catch (error) {
          void window.showWarningMessage(
            error instanceof Error
              ? error.message
              : t("Could not change this target."),
          );
        }
      },
    ),
    languages.registerCodeActionsProvider(
      yamlSelector,
      {
        async provideCodeActions(doc, range, context, token) {
          if (context.only && !context.only.contains(CodeActionKind.QuickFix))
            return;
          if (
            context.triggerKind === CodeActionTriggerKind.Automatic &&
            !context.diagnostics.some(marksTarget)
          )
            return;
          const found = await brokenTarget(doc, range, token);
          return found && fixesFor(doc, found, context);
        },
      },
      { providedCodeActionKinds: [CodeActionKind.QuickFix] },
    ),
  );
}
