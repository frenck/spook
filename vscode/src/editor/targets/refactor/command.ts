import {
  commands,
  type ExtensionContext,
  ProgressLocation,
  type Uri,
  window,
  workspace,
} from "vscode";

import { homeName } from "../../../connection/home-name.ts";
import type { Remote } from "../../../connection/session.ts";
import { countText, t } from "../../../i18n.ts";
import { messageOf } from "../../../protocol/values.ts";
import type { registerLinkedEditor } from "../../configuration/linked-editor.ts";
import type { configurationProjects } from "../../configuration/workspace.ts";
import { tellTooOld } from "../../open-update.ts";
import type { registerSearch } from "../../search/search-editor.ts";
import { SpookTooOld } from "../../too-old.ts";
import type { DraftFiles } from "../../workspace/draft-files.ts";
import { registerPreviews } from "../../yaml/diff-preview.ts";
import { applyEdits } from "../../yaml/spans.ts";
import {
  availableReplacement,
  type Inventory,
  targetIssues,
} from "../target-health.ts";
import { pickReplacement } from "../target-picker.ts";
import type { registerTargetProblems } from "../target-problems.ts";
import { applyChanges } from "./apply.ts";
import { managedFiles, type Proposal, proposals } from "./changes.ts";
import { linkedFiles } from "./linked.ts";
import { reviewChanges } from "./review.ts";

type Sources = {
  current: () => Remote | undefined;
  targets: ReturnType<typeof registerTargetProblems>;
  projects: ReturnType<typeof configurationProjects>;
  linked: ReturnType<typeof registerLinkedEditor>["linked"];
  openFiles: ReturnType<typeof registerSearch>["openFiles"];
  files: DraftFiles;
};

export function registerReplacement(
  context: ExtensionContext,
  sources: Sources,
) {
  const previews = registerPreviews(context, "spook-target-preview");
  let running = false;
  async function replace(uri?: Uri, version?: number, offset?: number) {
    const remote = sources.current();
    const editor = window.activeTextEditor;
    if (!editor || !remote)
      throw new Error(t("Connect to a home and open a YAML file first."));
    const doc = editor.document;
    const initialVersion = doc.version;
    if (
      uri &&
      (doc.uri.toString() !== uri.toString() ||
        (version !== undefined && doc.version !== version))
    )
      return;
    const cursor = offset ?? doc.offsetAt(editor.selection.active);
    const source = await sources.targets.resolve(doc);
    if (doc.version !== initialVersion || sources.current() !== remote) return;
    const ref = source?.refs.find(
      (item) => item.start <= cursor && cursor <= item.end,
    );
    if (!source || !ref)
      throw new Error(
        t(
          "Place the cursor on a literal entity, area, device, floor or label ID in a managed or linked file.",
        ),
      );
    const managed = doc.uri.scheme === "spook";
    const current = () =>
      sources.current() === remote &&
      source.current() &&
      !source.busy?.() &&
      (managed || workspace.isTrusted);
    if (!current()) return;
    const scope = managed ? t("Managed drafts") : t("Linked files");
    const scopeInSentence = managed ? t("managed drafts") : t("linked files");
    const { data } = source;
    const inventory = await data.inventory();
    if (!inventory) throw new Error(t("Could not verify the current targets."));
    if (!current()) return;
    const missing = (snapshot: Inventory) => {
      if (ref.kind !== "entity") return;
      const issue = targetIssues([ref], snapshot)[0];
      return issue?.status === "missing" ? issue : undefined;
    };
    const original = missing(inventory);
    const renameEvidence = (issue: typeof original, snapshot: Inventory) => {
      if (!issue) return;
      if (original?.renamedTo) return issue.renamedTo;
      const id = issue.renamedTo ?? sources.targets.renamed(ref);
      return id && snapshot.registry.lookup("entity", id)?.id;
    };
    const renamed = renameEvidence(original, inventory);
    const pick = await pickReplacement(
      inventory,
      ref,
      scope + " · " + homeName(remote),
      { renamed },
    );
    if (!pick || !current()) return;
    const result = await window.withProgress(
      {
        location: ProgressLocation.Notification,
        title: t("Finding targets in {0}", scopeInSentence),
        cancellable: true,
      },
      async (_, token) => {
        const cancelled = () => token.isCancellationRequested || !current();
        const found = managed
          ? await managedFiles(
              remote,
              ref.id,
              sources.openFiles,
              sources.files.referenceUri,
              current,
              cancelled,
            )
          : await linkedFiles(
              sources.projects,
              sources.linked,
              current,
              cancelled,
            );
        const plan = await proposals(found.files, ref, pick.id, cancelled);
        if (!plan || cancelled()) return;
        return {
          files: plan.files,
          skipped: plan.skipped + found.skipped,
          partial: "truncated" in found && found.truncated,
        };
      },
    );
    if (!result || !current()) return;
    const { files, skipped, partial } = result;
    if (!files.length) {
      void window.showInformationMessage(
        t("No safe replacements found.") +
          (skipped ? t(" Some files could not be checked.") : "") +
          (partial ? t(" The search was limited.") : ""),
      );
      return;
    }
    const selected = await reviewChanges(
      files,
      ref.id,
      pick.id,
      homeName(remote) + (partial ? " · " + t("Partial results") : ""),
      skipped,
      (file) =>
        previews.show(
          `${ref.id} → ${pick.id} · ${file.label}`,
          file.text,
          applyEdits(file.text, file.changes),
        ),
      current,
    );
    if (!selected?.length || !current()) return;
    const count = selected.reduce((sum, file) => sum + file.changes.length, 0);
    const confirm = await window.showWarningMessage(
      countText(
        selected.length,
        "Replace {1} with {2} in {0} file?",
        "Replace {1} with {2} in {0} files?",
        ref.id,
        pick.id,
      ),
      {
        modal: true,
        detail: [
          homeName(remote) + " · " + scope,
          managed
            ? t(
                "Review and save each changed draft to publish it to Home Assistant.",
              )
            : t(
                "VS Code Auto Save may write linked files immediately. Home Assistant will not be reloaded.",
              ),
          t("This leaves the Home Assistant registry unchanged."),
        ].join("\n"),
      },
      countText(count, "Apply {0} Change", "Apply {0} Changes"),
    );
    if (!confirm || !current()) return;
    await applyChanges(
      selected,
      remote.home,
      sources.files.lookup,
      current,
      async () => {
        data.invalidateTargets();
        const latest = await data.inventory();
        // A reused ID can still be enabled. A history-backed suggestion must
        // retain its registry evidence even if an old session hint survives.
        if (
          latest &&
          pick.id === renamed &&
          renameEvidence(missing(latest), latest) !== pick.id
        )
          throw new Error(t("The rename changed. Review replacements again."));
        return !!latest && availableReplacement(latest, ref.kind, pick.id);
      },
    );
    void reviewApplied(
      selected,
      remote,
      sources.current,
      count,
      scopeInSentence,
      managed,
    ).catch(() =>
      window.showWarningMessage(
        t("Changes applied. Reopen the changed files from Explorer."),
      ),
    );
  }
  context.subscriptions.push(
    commands.registerCommand(
      "spook.replaceAcrossFiles",
      async (...args: Parameters<typeof replace>) => {
        if (running) {
          void window.showInformationMessage(
            t("A replacement review is already open."),
          );
          return;
        }
        running = true;
        try {
          await replace(...args);
        } catch (error) {
          if (error instanceof SpookTooOld) {
            void tellTooOld(error.remote, error.feature);
            return;
          }
          void window.showWarningMessage(
            messageOf(error, t("Could not replace targets.")),
          );
        } finally {
          running = false;
        }
      },
    ),
  );
  return previews.clear;
}

async function reviewApplied(
  selected: Proposal[],
  remote: Remote,
  current: Sources["current"],
  count: number,
  scope: string,
  managed: boolean,
) {
  const review = await window.showInformationMessage(
    countText(
      count,
      "Applied {0} change in {1}.",
      "Applied {0} changes in {1}.",
      scope,
    ) +
      " " +
      (managed
        ? t("Save each draft to publish.")
        : t("Home Assistant was not reloaded.")),
    t("Review Files…"),
  );
  if (!review || current() !== remote) return;
  const file = await window.showQuickPick(
    selected.map(({ uri, label, description }) => ({
      uri,
      label,
      description,
    })),
    {
      title: t("Changed files") + " · " + homeName(remote),
      matchOnDescription: true,
    },
  );
  if (!file || current() !== remote) return;
  const changed = workspace.textDocuments.find(
    (open) => open.uri.toString() === file.uri.toString(),
  );
  if (changed && !changed.isClosed)
    await window.showTextDocument(changed, { preview: false });
}
