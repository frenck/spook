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
import { t } from "../../../i18n.ts";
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
import type { TargetReference } from "../target-references.ts";
import { applyChanges } from "./apply.ts";
import { managedFiles, proposals } from "./changes.ts";
import { confirmReplacement, reviewApplied, scopeTexts } from "./confirm.ts";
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

// Everywhere the target can be replaced. Undefined when it was cancelled.
function findChanges(
  sources: Sources,
  remote: Remote,
  search: {
    ref: TargetReference;
    replacement: string;
    managed: boolean;
    current: () => boolean;
  },
) {
  const { ref, replacement, managed, current } = search;
  return window.withProgress(
    {
      location: ProgressLocation.Notification,
      title: t("Finding targets in {0}", scopeTexts(managed).inSentence),
      cancellable: true,
    },
    async (_, token) => {
      const cancelled = () => token.isCancellationRequested || !current();
      const found = managed
        ? await managedFiles(remote, ref.id, sources, { current, cancelled })
        : await linkedFiles(
            sources.projects,
            sources.linked,
            current,
            cancelled,
          );
      const plan = await proposals(found.files, ref, replacement, cancelled);
      if (!plan || cancelled()) return;
      return {
        files: plan.files,
        skipped: plan.skipped + found.skipped,
        partial: "truncated" in found && found.truncated,
      };
    },
  );
}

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
    const scope = scopeTexts(managed);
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
    const renamedIn = (snapshot: Inventory) => {
      const issue = missing(snapshot);
      if (!issue) return;
      if (original?.renamedTo) return issue.renamedTo;
      const id = issue.renamedTo ?? sources.targets.renamed(ref);
      return id && snapshot.registry.lookup("entity", id)?.id;
    };
    const renamed = renamedIn(inventory);
    const pick = await pickReplacement(
      inventory,
      ref,
      scope.title + " · " + homeName(remote),
      { renamed },
    );
    if (!pick || !current()) return;
    const result = await findChanges(sources, remote, {
      ref,
      replacement: pick.id,
      managed,
      current,
    });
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
    const ids = { from: ref.id, to: pick.id };
    const selected = await reviewChanges(
      files,
      {
        ...ids,
        home: homeName(remote) + (partial ? " · " + t("Partial results") : ""),
        skipped,
      },
      (file) =>
        previews.show(
          `${ref.id} → ${pick.id} · ${file.label}`,
          file.text,
          applyEdits(file.text, file.changes),
        ),
      current,
    );
    if (!selected?.length || !current()) return;
    const confirm = await confirmReplacement(selected, ids, remote, scope);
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
        if (latest && pick.id === renamed && renamedIn(latest) !== pick.id)
          throw new Error(t("The rename changed. Review replacements again."));
        return !!latest && availableReplacement(latest, ref.kind, pick.id);
      },
    );
    void reviewApplied(selected, remote, scope, sources.current).catch(() =>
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
