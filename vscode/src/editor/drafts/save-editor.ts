import { t } from "../../i18n.ts";
import {
  commands,
  Range,
  Selection,
  window,
  workspace,
  WorkspaceEdit,
  type TextDocument,
  type Memento,
} from "vscode";
import { preserveBlueprintDefaults } from "../blueprints/submission.ts";
import { dashboardDetails } from "../dashboards/dashboard-details.ts";
import { assignCreatedCategory } from "../workspace/change-category.ts";
import { firstSave } from "./first-save.ts";
import { roundTripGuard } from "../roundtrip/guard.ts";
import type { HomeData } from "../home/home-data.ts";
import { schemasFor, fieldProblems } from "../validation/input-problems.ts";
import { displayName, homeHost } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { accessIssue } from "./incoming.ts";
import {
  render,
  type Draft,
  type EditorAPI,
  type ManagedDocument,
} from "./draft.ts";
import type { Landed } from "./landing.ts";
import { stage } from "./stage.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";

type Options = {
  globalState: Memento;
  api: EditorAPI;
  files: Pick<
    DraftFiles,
    | "adopt"
    | "trackSave"
    | "creationRejected"
    | "persist"
    | "comparison"
    | "originalComparison"
    | "lookup"
  >;
  current: () => Remote | undefined;
  keepPrevious?: (doc: TextDocument) => boolean;
  dataFor?: (doc: TextDocument) => HomeData | undefined;
  stopInspection: (doc: TextDocument) => void;
  refreshExplorer: (scriptChanged?: boolean) => void;
  adopted: () => void;
  paint: (doc: TextDocument) => void;
  beforeWrite?: (draft: Draft) => void;
  compareOriginal: (doc: TextDocument, draft: Draft) => Promise<void>;
  rejected: (doc: TextDocument, draft: Draft) => Promise<unknown>;
  landed: (save: Landed) => void;
};

const sceneReloadKey = "spook.scenes.reloadAcknowledged";

// Typing can go on while Home Assistant saves what was there before.
function editedSince(
  draft: Draft | undefined,
  doc: TextDocument | undefined,
  submitted: string,
) {
  return (
    (!!draft && draft.text !== submitted) ||
    (!!doc && !doc.isClosed && doc.getText() !== submitted)
  );
}

export function draftEdits({
  globalState,
  api,
  files,
  current,
  dataFor,
  keepPrevious,
  stopInspection,
  refreshExplorer,
  adopted,
  paint,
  rejected,
  beforeWrite,
  compareOriginal,
  landed,
}: Options) {
  const { persist, comparison, lookup } = files;
  // The same warning before every scene is one that nobody reads.
  let sceneReloadKnown = false;
  const roundTrip = roundTripGuard({
    globalState,
    async ask(review) {
      const choice = await window.showWarningMessage(
        review.message,
        { modal: true, detail: review.detail },
        { title: t("Save"), id: "publish" as const },
        {
          title: t("Save and Don’t Ask Again About These"),
          id: "remember" as const,
        },
      );
      return choice?.id;
    },
  });
  function readGuard(doc: TextDocument, draft: Draft) {
    const remote = current();
    const { revision, ref } = draft;
    const version = doc.version;
    function check(expectedVersion = version, expectedRevision = revision) {
      if (
        !remote ||
        remote.home !== draft.home ||
        current() !== remote ||
        lookup(doc.uri) !== draft ||
        draft.ref !== ref ||
        doc.isClosed ||
        doc.version !== expectedVersion ||
        draft.revision !== expectedRevision
      )
        throw new Error(t("The draft or connection changed. Try again."));
    }
    check();
    return check;
  }

  // The home changed after the draft started, so there are two answers.
  async function chooseOriginal(draft: Draft) {
    const choice = await window.showQuickPick(
      [
        {
          label: t("Compare with Saved"),
          detail: t("What Home Assistant has now."),
          original: false,
        },
        {
          label: t("Compare with Original"),
          detail: t("What Home Assistant had when you started this draft."),
          original: true,
        },
      ],
      {
        title: `${draft.ref.id} · ${homeHost(draft.home)}`,
        placeHolder: t(
          "Home Assistant changed since you started this draft. Choose what to compare it with.",
        ),
      },
    );
    return choice?.original;
  }

  async function compare(doc: TextDocument, draft: Draft) {
    if (current()?.home !== draft.home) return compareOriginal(doc, draft);

    const check = readGuard(doc, draft);
    let item: ManagedDocument;
    try {
      item = await draft.remote(api);
    } catch (error) {
      // Without a saved version, what the draft started from is all there is.
      if (draft.original === undefined || !accessIssue(error)) throw error;
      check();
      return compareOriginal(doc, draft);
    }
    check();

    if (draft.original !== undefined && item.revision !== draft.revision) {
      const original = await chooseOriginal(draft);
      if (original === undefined) return;
      check();
      if (original) return compareOriginal(doc, draft);
    }

    const uri = comparison(doc.uri, item);
    await commands.executeCommand(
      "vscode.diff",
      uri,
      doc.uri,
      `${draft.ref.id} · ${homeHost(draft.home)} · Saved ↔ Draft`,
    );
  }

  // For a change that was saved outside this tab. A tab with edits still shows
  // the version from before it, so that one is compared with what is saved now.
  async function seeChange(
    doc: TextDocument,
    draft: Draft,
    before: string | undefined,
  ) {
    const name = `${draft.ref.id} · ${homeHost(draft.home)}`;
    if (!draft.conflict) {
      if (before === undefined) return;
      await commands.executeCommand(
        "vscode.diff",
        files.originalComparison(doc.uri, before),
        doc.uri,
        `${name} · Before ↔ Saved`,
      );
      return;
    }

    const check = readGuard(doc, draft);
    const saved = await draft.remote(api);
    check();
    // Without the version it started from, the draft itself has to do.
    const known = before !== undefined;
    const now = comparison(doc.uri, saved);
    await commands.executeCommand(
      "vscode.diff",
      known ? files.originalComparison(doc.uri, before) : now,
      known ? now : doc.uri,
      `${name} · ${known ? "Before ↔ Saved" : "Saved ↔ Draft"}`,
    );
  }

  async function reload(doc: TextDocument, draft: Draft) {
    const check = readGuard(doc, draft);
    const item = await draft.remote(api);
    check();
    const before = doc.getText();
    const saved = render(item.config);
    const text = before.includes("\r\n")
      ? saved.replace(/\r?\n/g, "\r\n")
      : saved;

    const edited = doc.isDirty || !!draft.snapshot;

    // A save drops comments and formatting that Home Assistant does not keep.
    // The tab still has them, so leave it alone when there is nothing new.
    if (!edited && item.revision === draft.revision) {
      window.setStatusBarMessage(t("Draft matches Home Assistant."), 4000);
      return;
    }
    // Only edits can get lost. Without them, reloading just reloads.
    if (edited && before !== text) {
      const choice = await window.showWarningMessage(
        t(
          "Replace the draft of {0} with the saved {1} from {2}?",
          draft.ref.id,
          t(draft.kind),
          homeHost(draft.home),
        ),
        { modal: true, detail: t("Local changes will be discarded.") },
        t("Reload"),
      );
      if (!choice) return;
      check();
      const latest = await draft.remote(api);
      check();
      if (latest.revision !== item.revision)
        throw new Error(t("Home Assistant changed again. Reload cancelled."));
    }

    let version = doc.version;
    if (before !== text) {
      const edit = new WorkspaceEdit();
      edit.replace(
        doc.uri,
        new Range(doc.positionAt(0), doc.positionAt(before.length)),
        text,
      );
      if (!(await workspace.applyEdit(edit)))
        throw new Error(t("Could not replace the draft."));
      version++;
      check(version);
      // The saved text is in the editor already, so nothing was cancelled.
      if (doc.getText() !== text)
        throw new Error(
          t("The draft changed while it reloaded. Review it before saving."),
        );
    }
    stopInspection(doc);
    draft.reset(item, text);
    await persist(doc.uri, draft);
    check(version, item.revision);
    if (doc.getText() !== text || !(await stage(doc)))
      throw new Error(t("Could not confirm the reloaded draft."));
  }

  async function restorePrevious(doc: TextDocument, draft: Draft) {
    const version = doc.version;
    const attached = readGuard(doc, draft);
    function check() {
      attached();
      if (doc.isDirty || doc.getText() !== draft.text)
        throw new Error(
          t("The draft or connection changed. Restore cancelled."),
        );
    }
    check();
    const { saved, previous } = await draft.reviewPrevious(api);
    check();
    await window.showTextDocument(doc, { preview: false });
    check();
    await commands.executeCommand(
      "vscode.diff",
      comparison(doc.uri, saved),
      files.originalComparison(doc.uri, previous.text),
      `${draft.ref.id} · ${homeHost(draft.home)} · Saved ↔ Previous`,
      { preview: false },
    );
    check();
    const choice = await window.showInformationMessage(
      t(
        "Restore the previous revision of {0} from {1} locally? Home Assistant will stay unchanged.",
        draft.ref.id,
        homeHost(draft.home),
      ),
      t("Restore Locally"),
    );
    if (!choice) return;
    check();
    const reviewed = await draft.reviewPrevious(api);
    check();
    if (
      reviewed.previous !== previous ||
      reviewed.saved.revision !== saved.revision
    )
      throw new Error(t("The document changed. Restore cancelled."));
    const before = doc.getText();
    const restored = before.includes("\r\n")
      ? previous.text.replace(/\r?\n/g, "\r\n")
      : previous.text;
    const edit = new WorkspaceEdit();
    edit.replace(
      doc.uri,
      new Range(doc.positionAt(0), doc.positionAt(before.length)),
      restored,
    );
    if (!(await workspace.applyEdit(edit)))
      throw new Error(t("Could not restore the previous revision."));
    attached(version + 1);
    stopInspection(doc);
    if (doc.getText() !== restored || !(await stage(doc)))
      throw new Error(
        t("Review the draft. The local restore could not be confirmed."),
      );
    attached(version + 1);
    if (doc.isDirty || doc.getText() !== restored || draft.text !== restored)
      throw new Error(
        t("Review the draft. The local restore could not be confirmed."),
      );
    await window.showTextDocument(doc, { preview: false });
    attached(version + 1);
    window.setStatusBarMessage(
      t("Spook: Restored locally. Review before saving to Home Assistant."),
      6000,
    );
  }

  // Asked once per window, because every scene that is saved does the same.
  async function confirmSceneReload(remote: Remote) {
    if (sceneReloadKnown || globalState.get<boolean>(sceneReloadKey))
      return true;

    const choice = await window.showWarningMessage(
      t("Save this scene to {0}?", remote.name),
      {
        modal: true,
        detail: t(
          "Home Assistant reloads scenes after saving. This clears temporary scenes created with scene.create. Saving does not activate the scene.",
        ),
      },
      { title: t("Save Scene"), id: "save" },
      { title: t("Save and Don’t Ask Again"), id: "remember" },
    );
    if (!choice) return false;

    sceneReloadKnown = true;
    // Failing to remember only means asking again in the next window.
    if (choice.id === "remember")
      void globalState.update(sceneReloadKey, true).then(undefined, () => {});
    return true;
  }

  async function save(doc: TextDocument, draft: Draft, expected?: string) {
    if (expected !== undefined && expected !== doc.getText())
      throw new Error(
        t(
          "The draft changed during rename. Review the local edits before saving.",
        ),
      );
    // Local staging can outlive a reconnect, even to the same address.
    const remote = current();
    const { ref, revision } = draft;
    if (doc.isDirty && !(await stage(doc)))
      throw new Error(t("Could not stage this draft locally."));
    if (
      doc.isClosed ||
      doc.isDirty ||
      lookup(doc.uri) !== draft ||
      current() !== remote ||
      draft.ref !== ref ||
      draft.revision !== revision ||
      doc.getText() !== draft.text ||
      (expected !== undefined && expected !== draft.text)
    )
      throw new Error(
        t("The draft changed. Save again to publish the latest edit."),
      );
    if (!draft.snapshot) {
      window.setStatusBarMessage(t("There are no edits to save."), 2500);
      return;
    }
    const submitted = doc.getText();
    const version = doc.version;
    const data = dataFor?.(doc);
    const valid = () =>
      !doc.isClosed &&
      !doc.isDirty &&
      doc.version === version &&
      lookup(doc.uri) === draft &&
      current() === remote &&
      dataFor?.(doc) === data &&
      draft.ref === ref &&
      (draft.revision === revision ||
        (draft.isNew && draft.revision === "creating")) &&
      draft.text === submitted;
    function check() {
      if (!valid() || doc.getText() !== submitted)
        throw new Error(
          t(
            "The draft or connection changed during review. Save again to publish the latest edit.",
          ),
        );
    }
    if (
      draft.kind !== "scene" &&
      remote?.home === draft.home &&
      (data?.supportsSchemas || data?.supportsPlatforms)
    ) {
      const fields = await fieldProblems(
        submitted,
        schemasFor(data),
        () => !valid(),
      );
      check();
      if (fields.length) {
        const lines = fields
          .slice(0, 5)
          .map(({ start, message }) =>
            t("Line {0} · {1}", doc.positionAt(start).line + 1, message),
          );
        if (fields.length > lines.length)
          lines.push(t("And {0} more.", fields.length - lines.length));
        const choice = await window.showWarningMessage(
          t("This draft contains fields the connected home rejects."),
          { modal: true, detail: lines.join("\n") },
          { title: t("Review"), id: "review" },
          { title: t("Save Anyway"), id: "save" },
        );
        if (!choice) return;
        check();
        if (choice.id === "review") {
          const editor = await window.showTextDocument(doc, { preview: false });
          check();
          const { start, end } = fields[0];
          editor.selection = new Selection(
            doc.positionAt(start),
            doc.positionAt(end),
          );
          editor.revealRange(editor.selection);
          return;
        }
        if (choice.id !== "save") return;
      }
    }
    if (!(await roundTrip.confirm(draft, submitted))) return;
    if (draft.kind === "scene" && remote?.home === draft.home) {
      check();
      if (!(await confirmSceneReload(remote))) return;
    }
    check();
    if (draft.isNew) {
      if (!remote)
        throw new Error(t("Reconnect to Home Assistant to create this draft."));
      const created = await firstSave(
        draft,
        remote,
        submitted,
        valid,
        () => persist(doc.uri, draft),
        () => dashboardDetails(remote, draft.ref.id, valid),
        beforeWrite,
        () => files.creationRejected(doc.uri, draft),
      );
      if (!created) return;
      await files.adopt(doc.uri, draft, submitted, created.ref, created.item);
      const folder = draft.pendingCategory;
      const assigned =
        folder &&
        (await assignCreatedCategory(
          remote,
          created.ref,
          created.item,
          folder,
          () => current() === remote,
        ));
      refreshExplorer(draft.kind === "script" && current() === remote);
      adopted();
      if (!doc.isClosed) paint(doc);
      landed({
        doc,
        remote,
        ref: created.ref,
        submitted,
        loaded: true,
        newer: editedSince(lookup(doc.uri), doc, submitted),
      });
      if (folder && !assigned)
        void window.showWarningMessage(
          t(
            "Created {0} on {1}, but couldn't confirm its category “{2}”. Refresh the home view and use Change Category if needed.",
            created.ref.id,
            remote.name,
            folder.name,
          ),
        );
      return;
    }
    const tracking = files.trackSave(doc.uri, draft);
    try {
      let result;
      try {
        const retain = keepPrevious?.(doc);
        result = await draft.publish(
          api,
          submitted,
          (_, config, saved) => {
            check();
            if (draft.kind !== "dashboard" && draft.kind !== "scene")
              preserveBlueprintDefaults(
                config.use_blueprint,
                saved.config.use_blueprint,
                draft.original,
                submitted,
              );
            beforeWrite?.(draft);
          },
          () =>
            !!retain &&
            !doc.isClosed &&
            current() === remote &&
            lookup(doc.uri) === draft &&
            !!keepPrevious?.(doc),
        );
      } catch (error) {
        // Only a definitive rejection warrants a read-only follow-up. Never retry
        // the write or diagnose a newer buffer as the rejected draft.
        if (!(
          error instanceof Error &&
          "code" in error &&
          error.code === "invalid_config" &&
          remote &&
          remote === current() &&
          remote.client.result.capabilities.includes("editor.validate") &&
          !doc.isClosed &&
          version === doc.version &&
          lookup(doc.uri) === draft
        ))
          throw error;
        try {
          await rejected(doc, draft);
        } catch {
          throw error;
        }
        return;
      }
      refreshExplorer(draft.kind === "script" && current() === remote);
      stopInspection(doc);
      const closed = doc.isClosed || lookup(doc.uri) !== draft;
      let recovered = false;
      try {
        if (closed) recovered = await tracking.persistClosed();
        else {
          paint(doc);
          await persist(doc.uri, draft);
          recovered = true;
        }
      } catch {
        void window.showWarningMessage(
          t(
            "Saved to Home Assistant, but the local recovery copy could not be updated.",
          ),
        );
      }
      if (!result.loaded) {
        const guidance =
          (!closed || recovered) && draft.recovery?.previous
            ? " " +
              (closed
                ? t(
                    "Reopen the document and run {0}",
                    t(
                      "Spook: Review Previous Revision to compare and restore locally.",
                    ),
                  )
                : t(
                    "Run {0}",
                    t(
                      "Spook: Review Previous Revision to compare and restore locally.",
                    ),
                  ))
            : "";
        void window.showWarningMessage(
          t(
            "Saved {0} to {1}, but Home Assistant did not confirm that it loaded. The version before it may still be running.",
            draft.ref.id,
            displayName(remote?.name, homeHost(draft.home)),
          ) +
            " " +
            (result.load_error ?? "") +
            guidance,
        );
      }
      if (remote)
        landed({
          doc,
          remote,
          ref: draft.ref,
          submitted,
          loaded: result.loaded,
          newer: editedSince(draft, closed ? undefined : doc, submitted),
        });
    } finally {
      tracking.dispose();
    }
  }

  return { compare, reload, save, restorePrevious, seeChange };
}
