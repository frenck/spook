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
  type Range,
  type TextDocument,
  type Uri,
  window,
} from "vscode";

import { countText, t } from "../../i18n.ts";
import { messageOf } from "../../protocol/values.ts";
import { yamlSelector } from "../completion/source.ts";
import type { OfferHelper } from "../helpers/create.ts";
import { independent, missingItems } from "./missing/items.ts";
import {
  HomeSessions,
  type Replacement,
  replaceTarget,
} from "./replace-target.ts";
import {
  type EntityRenames,
  needsRepair,
  replacements,
  targetIssues,
} from "./target-health.ts";
import type { TargetReference } from "./target-references.ts";
import type { TargetSource } from "./target-source.ts";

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
    (source === "Spook" &&
      typeof code === "string" &&
      code.startsWith("target.")) ||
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
  const sessions = new HomeSessions();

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
      // Show both IDs and highlight the literal. An eager CodeAction.edit
      // would run before the command can recheck the rename.
      const rename = {
        id: renamedTo,
        session: sessions.numberOf(data),
        history: !!inventory.registry.renamedEntity(ref.id),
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
          await replaceTarget(
            { resolve, renames, sessions },
            { uri, version, ref, all, choice },
          );
        } catch (error) {
          void window.showWarningMessage(
            messageOf(error, t("Could not change this target.")),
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
