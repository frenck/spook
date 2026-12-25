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
import { savedTogether } from "../automations/wrap/together.ts";
import { firstSave } from "./first-save.ts";
import { roundTripGuard } from "../roundtrip/guard.ts";
import { keepNotes } from "../roundtrip/keep-notes.ts";
import { applied, keepAsNotes } from "../roundtrip/notes.ts";
import type { HomeData } from "../home/home-data.ts";
import { schemasFor, fieldProblems } from "../validation/input-problems.ts";
import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { accessIssue } from "./incoming.ts";
import {
  parseDraft,
  render,
  type Draft,
  type EditorAPI,
  type ManagedDocument,
} from "./draft.ts";
import type { Saved } from "./history/keeper.ts";
import type { PutBack } from "./history/put-back.ts";
import type { HistoryItem } from "./history/versions.ts";
import type { Landed } from "./landing.ts";
import { historyItem } from "./previous.ts";
import { editedSince } from "./edited-since.ts";
import type { LostSave, SaveOutcome } from "./lost-save.ts";
import { stage } from "./stage.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";
import type { SummaryAbove } from "../summary/above.ts";
import { fromTheTop } from "../summary/top.ts";
import { quotesLike } from "../yaml/write.ts";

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
    | "copies"
    | "reopenLocal"
  >;
  current: () => Remote | undefined;
  keepPrevious?: (doc: TextDocument) => boolean;
  // Adds a save to the history. Nothing here waits for it.
  keepVersion: (doc: TextDocument, item: HistoryItem, save: Saved) => void;
  putBack: PutBack;
  // The text of an earlier version, when it was kept.
  findVersion: (draft: Draft, revision: string) => Promise<string | undefined>;
  dataFor?: (doc: TextDocument) => HomeData | undefined;
  stopInspection: (doc: TextDocument) => void;
  refreshExplorer: (scriptChanged?: boolean) => void;
  adopted: () => void;
  paint: (doc: TextDocument) => void;
  beforeWrite?: (draft: Draft) => void;
  compareOriginal: (doc: TextDocument, draft: Draft) => Promise<void>;
  summary: SummaryAbove;
  // Asks what the draft would do now, compared to what is saved.
  tryNow: (doc: TextDocument) => Promise<void>;
  rejected: (doc: TextDocument, draft: Draft) => Promise<unknown>;
  landed: (save: Landed) => void;
  // Shows what both sides changed as one, when that needs no question.
  combine: (doc: TextDocument, draft: Draft) => Promise<boolean>;
  // Looks in the home when a save got no answer, or waits until it is back.
  unanswered: (save: LostSave) => Promise<SaveOutcome | undefined>;
  // Somebody saved without a connection. The draft is all there is to keep.
  kept: (draft: Draft) => void;
};

// Text whose lost comments somebody said yes to, and maybe its fields as well.
type Reviewed = { text: string; fields: boolean };

function hasCode(error: unknown, code: string) {
  return error instanceof Error && "code" in error && error.code === code;
}

const sceneReloadKey = "spook.scenes.reloadAcknowledged";

export function draftEdits({
  globalState,
  api,
  files,
  current,
  dataFor,
  keepPrevious,
  keepVersion,
  putBack,
  findVersion,
  stopInspection,
  refreshExplorer,
  adopted,
  paint,
  rejected,
  beforeWrite,
  compareOriginal,
  summary,
  tryNow,
  landed,
  combine,
  unanswered,
  kept,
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
        ...(review.notes.length
          ? [{ title: t("Keep as Notes and Save"), id: "notes" as const }]
          : []),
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
        title: `${draft.ref.id} · ${homeName(draft.home)}`,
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

    const show = await summary.prepare({
      before: render(item.config),
      after: doc.getText(),
      shape: { kind: draft.kind },
      home: () => dataFor?.(doc),
      tryNow:
        draft.kind === "automation" || draft.kind === "script"
          ? () => tryNow(doc)
          : undefined,
    });
    check();

    const uri = comparison(doc.uri, item);
    await commands.executeCommand(
      "vscode.diff",
      uri,
      doc.uri,
      `${draft.ref.id} · ${homeName(draft.home)} · Saved ↔ Draft`,
      fromTheTop(),
    );
    show(uri, doc.uri);
  }

  // For a change that was saved outside this tab. A tab with edits still shows
  // the version from before it, so that one is compared with what is saved now.
  async function seeChange(
    doc: TextDocument,
    draft: Draft,
    change: { revision: string; text?: string },
  ) {
    // A tab without edits has the new version already, also when the connection
    // is gone since.
    const check = draft.conflict ? readGuard(doc, draft) : undefined;
    const saved = check && (await draft.remote(api));
    check?.();
    const before = change.text ?? (await findVersion(draft, change.revision));
    check?.();

    const now = saved ? comparison(doc.uri, saved, before) : doc.uri;
    const nowText = saved ? render(saved.config) : doc.getText();
    const known = before !== undefined;
    // Without the version it started from, the draft itself has to do.
    if (known || saved) {
      const show = await summary.prepare({
        before: known ? before : nowText,
        after: known ? nowText : doc.getText(),
        shape: { kind: draft.kind },
        home: () => dataFor?.(doc),
      });
      check?.();

      const left = known
        ? files.originalComparison(
            doc.uri,
            saved ? before : quotesLike(before, nowText),
          )
        : now;
      const right = known ? now : doc.uri;
      await commands.executeCommand(
        "vscode.diff",
        left,
        right,
        `${draft.ref.id} · ${homeName(draft.home)} · ${known ? "Before ↔ Saved" : "Saved ↔ Draft"}`,
        fromTheTop(),
      );
      show(left, right);
    }
    if (!known) {
      void window.showInformationMessage(
        t("Spook did not see the version from before this change."),
      );
      return;
    }
    putBack.offerBefore({
      item: historyItem(draft),
      text: before,
      saved:
        saved ??
        (current()?.home === draft.home
          ? { revision: draft.revision }
          : undefined),
      open: async () => doc,
    });
  }

  async function reload(doc: TextDocument, draft: Draft) {
    const check = readGuard(doc, draft);
    const item = await draft.remote(api);
    check();
    const before = doc.getText();
    const saved = quotesLike(render(item.config), before);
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
          homeName(draft.home),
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
    await putBack.review({
      uri: doc.uri,
      item: historyItem(draft),
      text: previous.text,
      name: "Previous",
      saved,
      open: async () => doc,
    });
  }

  // Asked once per window, because every scene that is saved does the same.
  async function confirmSceneReload(remote: Remote) {
    if (sceneReloadKnown || globalState.get<boolean>(sceneReloadKey))
      return true;

    const choice = await window.showWarningMessage(
      t("Save this scene to {0}?", homeName(remote)),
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

  // Both of these found another version in the home than the draft started from.
  async function conflicting(doc: TextDocument, draft: Draft, error: unknown) {
    if (!(await combine(doc, draft))) throw error;
  }

  const together = savedTogether({
    files,
    current,
    save: (doc, draft) => save(doc, draft, doc.getText(), undefined, true),
  });

  // Text that was reviewed needs no second round of the same questions, also
  // when only its comments moved since then. `complete` says that what it calls
  // was taken care of. A new item gives its key.
  async function save(
    doc: TextDocument,
    draft: Draft,
    expected?: string,
    reviewed?: Reviewed,
    complete = false,
  ): Promise<string | undefined> {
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
    if (remote?.home !== draft.home) return void kept(draft);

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
    const approved = reviewed?.text === submitted ? reviewed : undefined;
    if (
      !approved?.fields &&
      draft.kind !== "scene" &&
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
    const answer = approved ? true : await roundTrip.confirm(draft, submitted);
    if (!answer) return;
    if (answer !== true) {
      check();
      const moved = applied(submitted, keepAsNotes(submitted, answer));
      if (!(await keepNotes(doc, answer)))
        throw new Error(
          t("Could not keep the comments as notes. Nothing was saved."),
        );
      const known = { text: moved, fields: true };
      return save(doc, draft, undefined, known, complete);
    }
    if (draft.kind === "scene") {
      check();
      if (!(await confirmSceneReload(remote))) return;
    }
    check();
    if (!complete && (draft.kind === "automation" || draft.kind === "script")) {
      const ready = await together.before(
        { doc, draft, remote, text: submitted },
        check,
      );
      if (!ready) return;
      const { saved, text } = ready;
      if (saved.length) {
        // The text can have another ID in it by now, and nothing else.
        let arrived = false;
        try {
          const known = { text, fields: true };
          const key = await save(doc, draft, text, known, true);
          arrived = lookup(doc.uri) !== draft || draft.original === text;
          return key;
        } finally {
          // Then only the scripts are in the home, and somebody has to know.
          if (!arrived)
            void window.showInformationMessage(
              together.inHomeNow(remote, saved),
            );
        }
      }
      check();
    }
    if (draft.isNew) {
      let path: string | undefined;
      let created;
      try {
        created = await firstSave(
          draft,
          remote,
          submitted,
          valid,
          () => persist(doc.uri, draft),
          async () => {
            const details = await dashboardDetails(remote, draft.ref.id, valid);
            path = details?.path;
            return details;
          },
          beforeWrite,
          () => files.creationRejected(doc.uri, draft),
        );
      } catch (error) {
        // A new dashboard can be there after any of these. Its address tells.
        const failed = ["not_editable", "storage_error"].some((code) =>
          hasCode(error, code),
        );
        if (
          path === undefined ||
          !(failed || hasCode(error, "uncertain_create"))
        )
          throw error;
        const config = parseDraft(submitted, draft.kind);
        const outcome = await unanswered({
          doc,
          draft,
          remote,
          submitted,
          config,
          path,
        });
        // Then Home Assistant said why, and that is worth knowing.
        if (!outcome || (failed && outcome === "unsaved")) throw error;
        refreshExplorer();
        adopted();
        return;
      }
      if (!created) return;
      const { ref, item } = created;
      keepVersion(
        doc,
        { home: draft.home, ref, key: item.key },
        { text: submitted, revision: item.revision, config: item.config },
      );
      const managed = await files.adopt(
        doc.uri,
        draft,
        submitted,
        created.ref,
        created.item,
      );
      if (draft.calledAs && item.key !== draft.calledAs)
        await together.follow(draft.home, draft.calledAs, item.key);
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
        newer: editedSince(managed, doc, submitted),
        first: true,
      });
      if (folder && !assigned)
        void window.showWarningMessage(
          t(
            "Created {0} on {1}, but couldn't confirm its category “{2}”. Refresh Home and use Change Category if needed.",
            created.ref.id,
            homeName(remote),
            folder.name,
          ),
        );
      return item.key;
    }
    const tracking = files.trackSave(doc.uri, draft);
    let sent = undefined as Pick<Saved, "config" | "before"> | undefined;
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
            sent = { config, before: saved };
          },
          () =>
            !!retain &&
            !doc.isClosed &&
            current() === remote &&
            lookup(doc.uri) === draft &&
            !!keepPrevious?.(doc),
        );
      } catch (error) {
        if (hasCode(error, "conflict"))
          return void (await conflicting(doc, draft, error));
        if (hasCode(error, "uncertain_save") && sent) {
          const outcome = await unanswered({
            doc,
            draft,
            remote,
            submitted,
            ...sent,
          });
          if (!outcome) throw error;
          refreshExplorer(draft.kind === "script" && current() === remote);
          if (outcome === "saved" && !doc.isClosed) {
            stopInspection(doc);
            paint(doc);
          }
          if (outcome === "changed")
            await conflicting(doc, draft, draft.changedSince());
          return;
        }
        // Only a definitive rejection warrants a read-only follow-up. Never retry
        // the write or diagnose a newer buffer as the rejected draft.
        if (!(
          hasCode(error, "invalid_config") &&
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
      if (sent)
        keepVersion(doc, historyItem(draft), {
          ...sent,
          text: submitted,
          revision: result.revision,
        });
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
                    "Reopen the item and run Spook: Undo Last Save… to compare and restore locally.",
                  )
                : t(
                    "Run Spook: Undo Last Save… to compare and restore locally.",
                  ))
            : "";
        void window.showWarningMessage(
          t(
            "Saved {0} to {1}, but Home Assistant did not confirm that it loaded. The version before it may still be running.",
            draft.ref.id,
            homeName(remote),
          ) +
            " " +
            (result.load_error ?? "") +
            guidance,
        );
      }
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

  return {
    compare,
    reload,
    async save(doc: TextDocument, draft: Draft, expected?: string) {
      await save(doc, draft, expected);
    },
    // The merge asked about the comments. Nobody typed the text it made, so
    // whether every field in it fits is still to be asked.
    async saveMerged(doc: TextDocument, draft: Draft, text: string) {
      await save(doc, draft, text, { text, fields: false });
    },
    restorePrevious,
    seeChange,
    // Without the notes: a merge already wrote the text that it saves.
    confirmLosses: async (draft: Draft, text: string) =>
      (await roundTrip.confirm(draft, text, false)) === true,
  };
}
