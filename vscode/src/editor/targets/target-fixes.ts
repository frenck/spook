import { pickReplacement } from "./target-picker.ts";
import {
  CodeAction,
  CodeActionKind,
  CodeActionTriggerKind,
  commands,
  Disposable,
  languages,
  Range,
  window,
  workspace,
  WorkspaceEdit,
  type TextDocument,
  type Uri,
} from "vscode";
import { yamlSelector } from "../completion/source.ts";
import type { HomeData } from "../home/home-data.ts";
import {
  needsRepair,
  replacements,
  targetIssues,
  type EntityRenames,
} from "./target-health.ts";
import { type TargetReference } from "./target-references.ts";
import { repairEdits, type TargetDocument } from "./target-repairs.ts";

export type TargetSource = {
  kind: TargetDocument;
  data: HomeData;
  refs: TargetReference[];
  current: () => boolean;
  busy?: () => boolean;
};

export function registerTargetFixes(
  resolve: (doc: TextDocument) => Promise<TargetSource | undefined>,
  renames: () => EntityRenames,
) {
  async function replace(
    uri: Uri,
    version: number,
    ref: TargetReference,
    all: boolean,
  ) {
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
    const text = doc.getText();
    const refs = all
      ? source.refs.filter(
          (other) => other.id === ref.id && other.kind === ref.kind,
        )
      : [ref];
    const check = () => {
      if (!source.current() || source.busy?.())
        throw new Error(
          "The document or connection changed. Choose the target again.",
        );
    };
    check();
    const inventory = await data.inventory();
    check();
    if (!inventory) throw new Error("Could not verify the current targets.");
    if (!targetIssues([ref], inventory).some(needsRepair))
      throw new Error("This target is now available. No repair is needed.");
    const renamed = renames().lookup(ref);
    const picked = await pickReplacement(
      inventory,
      ref,
      refs.length === 1
        ? "This occurrence"
        : refs.length + " occurrences in this file",
      renamed,
    );
    if (!picked) return;
    check();
    // The picker can outlive a registry update.
    data.invalidateTargets();
    const latest = await data.inventory();
    check();
    if (
      !latest ||
      !replacements(latest, ref.kind).some((target) => target.id === picked.id)
    )
      throw new Error(
        "The selected target is no longer available. Choose again.",
      );
    if (!targetIssues([ref], latest).some(needsRepair))
      throw new Error("This target is now available. No repair is needed.");
    const edits = repairEdits(text, kind, refs, picked.id);
    const edit = new WorkspaceEdit();
    for (const change of edits)
      edit.replace(
        uri,
        new Range(doc.positionAt(change.start), doc.positionAt(change.end)),
        change.text,
      );
    if (!(await workspace.applyEdit(edit)))
      throw new Error("Could not replace the target.");
  }

  return Disposable.from(
    commands.registerCommand(
      "spook.replaceTarget",
      async (uri: Uri, version: number, ref: TargetReference, all: boolean) => {
        try {
          await replace(uri, version, ref, all);
        } catch (error) {
          void window.showWarningMessage(
            error instanceof Error
              ? error.message
              : "Could not change this target.",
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
            !context.diagnostics.some(
              (item) =>
                item.source === "Spook" &&
                String(item.code).startsWith("target."),
            )
          )
            return;
          const source = await resolve(doc);
          if (
            !source?.data.supportsTargets ||
            !source.current() ||
            token.isCancellationRequested
          )
            return;
          const { data, refs } = source;
          const version = doc.version;
          const start = doc.offsetAt(range.start);
          const end = doc.offsetAt(range.end);
          const ref = refs.find(
            (item) => item.start <= end && item.end >= start,
          );
          if (!ref) return;
          const inventory = await data.inventory().catch(() => undefined);
          if (
            !inventory ||
            doc.isClosed ||
            token.isCancellationRequested ||
            version !== doc.version ||
            !source.current()
          )
            return;
          const issue = targetIssues([ref], inventory)[0];
          if (!issue || !needsRepair(issue)) return;
          const count = refs.filter(
            (item) => item.kind === ref.kind && item.id === ref.id,
          ).length;
          function fix(title: string, all: boolean) {
            const action = new CodeAction(title, CodeActionKind.QuickFix);
            action.command = {
              title,
              command: "spook.replaceTarget",
              arguments: [doc.uri, version, ref, all],
            };
            return action;
          }
          const actions = [fix("Replace " + ref.id + "…", false)];
          if (count > 1)
            actions.push(
              fix(
                `Replace all ${count} occurrences of ${ref.id} in this file…`,
                true,
              ),
            );
          const title = "Review replacements across files…";
          const review = new CodeAction(title, CodeActionKind.QuickFix);
          review.command = {
            title,
            command: "spook.replaceAcrossFiles",
            arguments: [doc.uri, version, ref.start],
          };
          actions.push(review);
          return actions;
        },
      },
      { providedCodeActionKinds: [CodeActionKind.QuickFix] },
    ),
  );
}
