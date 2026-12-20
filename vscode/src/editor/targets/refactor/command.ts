import {
  commands,
  ProgressLocation,
  window,
  workspace,
  type ExtensionContext,
  type Uri,
} from "vscode";
import type { Remote } from "../../../connection/session.ts";
import type { registerLinkedEditor } from "../../configuration/linked-editor.ts";
import type { configurationProjects } from "../../configuration/workspace.ts";
import type { registerSearch } from "../../search/search-editor.ts";
import type { DraftFiles } from "../../workspace/draft-files.ts";
import {
  replacements,
  targetIssues,
  type Inventory,
} from "../target-health.ts";
import { pickReplacement } from "../target-picker.ts";
import type { registerTargetProblems } from "../target-problems.ts";
import { applyChanges } from "./apply.ts";
import {
  type Proposal,
  managedFiles,
  proposals,
  previewText,
} from "./changes.ts";
import { linkedFiles } from "./linked.ts";
import { registerPreviews } from "../../yaml/diff-preview.ts";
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
      throw new Error("Connect to a home and open a YAML file first.");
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
        "Place the cursor on a literal entity, area, device, floor or label ID in a managed or linked file.",
      );
    const managed = doc.uri.scheme === "spook";
    const current = () =>
      sources.current() === remote &&
      source.current() &&
      !source.busy?.() &&
      (managed || workspace.isTrusted);
    if (!current()) return;
    const scope = managed ? "Managed drafts" : "Linked files";
    const { data } = source;
    const inventory = await data.inventory();
    if (!inventory) throw new Error("Could not verify the current targets.");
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
      scope + " · " + remote.name,
      renamed,
    );
    if (!pick || !current()) return;
    const result = await window.withProgress(
      {
        location: ProgressLocation.Notification,
        title: "Finding targets in " + scope.toLowerCase(),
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
        "No safe replacements found." +
          (skipped ? " Some files could not be checked." : "") +
          (partial ? " The search was limited." : ""),
      );
      return;
    }
    const selected = await reviewChanges(
      files,
      ref.id,
      pick.id,
      remote.name + (partial ? " · Partial search" : ""),
      skipped,
      (file) =>
        previews.show(
          `${ref.id} → ${pick.id} · ${file.label}`,
          file.text,
          previewText(file),
        ),
      current,
    );
    if (!selected?.length || !current()) return;
    const count = selected.reduce((sum, file) => sum + file.changes.length, 0);
    const confirm = await window.showWarningMessage(
      `Replace ${ref.id} with ${pick.id} in ${selected.length} ${selected.length === 1 ? "file" : "files"}?`,
      {
        modal: true,
        detail: [
          remote.name + " · " + scope,
          managed
            ? "Review and save each changed draft to publish it to Home Assistant."
            : "VS Code Auto Save may write linked files immediately. Home Assistant will not be reloaded.",
          "This leaves the Home Assistant registry unchanged.",
        ].join("\n"),
      },
      `Apply ${count} ${count === 1 ? "Change" : "Changes"}`,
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
          throw new Error("The rename changed. Review replacements again.");
        return (
          !!latest &&
          replacements(latest, ref.kind).some((item) => item.id === pick.id)
        );
      },
    );
    void reviewApplied(
      selected,
      remote,
      sources.current,
      count,
      scope,
      managed,
    ).catch(() =>
      window.showWarningMessage(
        "Changes applied. Reopen the changed files from Explorer.",
      ),
    );
  }
  context.subscriptions.push(
    commands.registerCommand(
      "spook.replaceAcrossFiles",
      async (...args: Parameters<typeof replace>) => {
        if (running) {
          void window.showInformationMessage(
            "A replacement review is already open.",
          );
          return;
        }
        running = true;
        try {
          await replace(...args);
        } catch (error) {
          void window.showWarningMessage(
            error instanceof Error
              ? error.message
              : "Could not replace targets.",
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
    `Applied ${count} ${count === 1 ? "change" : "changes"} in ${scope.toLowerCase()}. ` +
      (managed
        ? "Save each draft to publish."
        : "Home Assistant was not reloaded."),
    "Review Files…",
  );
  if (!review || current() !== remote) return;
  const file = await window.showQuickPick(
    selected.map(({ uri, label, description }) => ({
      uri,
      label,
      description,
    })),
    { title: "Changed files · " + remote.name, matchOnDescription: true },
  );
  if (!file || current() !== remote) return;
  const changed = workspace.textDocuments.find(
    (open) => open.uri.toString() === file.uri.toString(),
  );
  if (changed && !changed.isClosed)
    await window.showTextDocument(changed, { preview: false });
}
