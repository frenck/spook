import { type Memento, Selection, type TextDocument, window } from "vscode";

import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";
import { errorCode } from "../../protocol/values.ts";
import { preserveBlueprintDefaults } from "../blueprints/submission.ts";
import { dashboardDetails } from "../dashboards/dashboard-details.ts";
import type { HomeData } from "../home/home-data.ts";
import { roundTripGuard } from "../roundtrip/guard.ts";
import { keepNotes } from "../roundtrip/keep-notes.ts";
import { keepAsNotes } from "../roundtrip/notes.ts";
import { fieldProblems, schemasFor } from "../validation/input-problems.ts";
import { assignCreatedCategory } from "../workspace/change-category.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";
import { lineEndsLike } from "../workspace/editor-text.ts";
import { applyEdits } from "../yaml/spans.ts";
import { quotesLike } from "../yaml/write.ts";
import { type ComparingOptions, draftComparisons } from "./comparing.ts";
import { type Draft, parseDraft, render } from "./draft.ts";
import { editedSince } from "./edited-since.ts";
import { dashboardMayExist, firstSave } from "./first-save.ts";
import type { Saved } from "./history/keeper.ts";
import type { HistoryItem } from "./history/versions.ts";
import type { Landed } from "./landing.ts";
import type { LostSave, SaveOutcome } from "./lost-save.ts";
import { historyItem } from "./previous.ts";
import { readGuards } from "./read-guard.ts";
import { replaceText } from "./replace-text.ts";
import { stage } from "./stage.ts";
import { savedTogether } from "./together.ts";

type Options = ComparingOptions & {
  globalState: Memento;
  files: Pick<
    DraftFiles,
    | "adopt"
    | "trackSave"
    | "creationRejected"
    | "persist"
    | "lookup"
    | "copies"
    | "reopenLocal"
  >;
  keepPrevious?: (doc: TextDocument) => boolean;
  // Adds a save to the history. Nothing here waits for it.
  keepVersion: (doc: TextDocument, item: HistoryItem, save: Saved) => void;
  stopInspection: (doc: TextDocument) => void;
  refreshExplorer: (scriptChanged?: boolean) => void;
  adopted: () => void;
  paint: (doc: TextDocument) => void;
  beforeWrite?: (draft: Draft) => void;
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

type SaveOptions = {
  // The text it is about. With anything else in the editor, nothing is saved.
  expected?: string;
  // This needs no second round of the same questions, also when only its
  // comments moved since then.
  reviewed?: Reviewed;
  // The scripts that it calls were taken care of.
  scriptsReady?: boolean;
};

// What is about to be sent, and what has to stay the same until then.
type Submission = {
  doc: TextDocument;
  draft: Draft;
  remote: Remote;
  text: string;
  version: number;
  data: HomeData | undefined;
  valid: () => boolean;
  // For after every wait. Fails when somebody typed, or when the draft or the
  // connection changed.
  check: () => void;
};

type Sent = Pick<Saved, "config" | "before">;

const sceneReloadKey = "spook.scenes.reloadAcknowledged";

export function draftEdits(options: Options) {
  const {
    globalState,
    api,
    files,
    current,
    dataFor,
    keepPrevious,
    keepVersion,
    stopInspection,
    refreshExplorer,
    adopted,
    paint,
    rejected,
    beforeWrite,
    landed,
    combine,
    unanswered,
    kept,
  } = options;
  const { persist, lookup } = files;
  const readGuard = readGuards(current, lookup);
  const { compare, seeChange, restorePrevious } = draftComparisons(
    options,
    readGuard,
  );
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

  async function reload(doc: TextDocument, draft: Draft) {
    const check = readGuard(doc, draft);
    const item = await draft.remote(api);
    check();
    const before = doc.getText();
    const text = lineEndsLike(quotesLike(render(item.config), before), before);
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
      if (!(await replaceText(doc, text)))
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
    save: (doc, draft) =>
      save(doc, draft, { expected: doc.getText(), scriptsReady: true }),
  });

  // Writes the text to the draft, and takes down what a save is about. Gives
  // nothing when there is nothing to save, or no home to save it to.
  async function prepare(
    doc: TextDocument,
    draft: Draft,
    expected: string | undefined,
  ): Promise<Submission | undefined> {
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

    const text = doc.getText();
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
      draft.text === text;
    function check() {
      if (!valid() || doc.getText() !== text)
        throw new Error(
          t(
            "The draft or connection changed during review. Save again to publish the latest edit.",
          ),
        );
    }
    return { doc, draft, remote, text, version, data, valid, check };
  }

  // Says whether to go on. Somebody can also choose to look at the first field.
  async function confirmFields({
    doc,
    draft,
    text,
    data,
    valid,
    check,
  }: Submission) {
    if (
      draft.kind === "scene" ||
      !(data?.supportsSchemas || data?.supportsPlatforms)
    )
      return true;

    const fields = await fieldProblems(text, schemasFor(data), () => !valid());
    check();
    if (!fields.length) return true;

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
    if (!choice) return false;
    check();
    if (choice.id !== "review") return choice.id === "save";

    const editor = await window.showTextDocument(doc, { preview: false });
    check();
    const { start, end } = fields[0];
    editor.selection = new Selection(
      doc.positionAt(start),
      doc.positionAt(end),
    );
    editor.revealRange(editor.selection);
    return false;
  }

  // Asks what there is to ask, and then sends it. A new item gives its key.
  async function save(
    doc: TextDocument,
    draft: Draft,
    { expected, reviewed, scriptsReady = false }: SaveOptions = {},
  ): Promise<string | undefined> {
    const submission = await prepare(doc, draft, expected);
    if (!submission) return;
    const { remote, text, check } = submission;

    const approved = reviewed?.text === text ? reviewed : undefined;
    if (!approved?.fields && !(await confirmFields(submission))) return;

    const answer = approved ? true : await roundTrip.confirm(draft, text);
    if (!answer) return;
    if (answer !== true) {
      check();
      const moved = applyEdits(text, keepAsNotes(text, answer));
      if (!(await keepNotes(doc, answer)))
        throw new Error(
          t("Could not keep the comments as notes. Nothing was saved."),
        );
      return save(doc, draft, {
        reviewed: { text: moved, fields: true },
        scriptsReady,
      });
    }

    if (draft.kind === "scene") {
      check();
      if (!(await confirmSceneReload(remote))) return;
    }
    check();

    if (
      !scriptsReady &&
      (draft.kind === "automation" || draft.kind === "script")
    ) {
      const ready = await together.before({ doc, draft, remote, text }, check);
      if (!ready) return;
      if (ready.saved.length)
        return saveAfterScripts(submission, ready.saved, ready.text);
      check();
    }
    if (draft.isNew) return create(submission);
    await publish(submission);
  }

  // The scripts it calls are in the home by now. The text can have another ID
  // in it because of that, and nothing else.
  async function saveAfterScripts(
    { doc, draft, remote }: Submission,
    scripts: string[],
    text: string,
  ) {
    let arrived = false;
    try {
      const key = await save(doc, draft, {
        expected: text,
        reviewed: { text, fields: true },
        scriptsReady: true,
      });
      arrived = lookup(doc.uri) !== draft || draft.original === text;
      return key;
    } finally {
      // Then only the scripts are in the home, and somebody has to know.
      if (!arrived)
        void window.showInformationMessage(together.inHomeNow(remote, scripts));
    }
  }

  async function create(submission: Submission) {
    const { doc, draft, remote, text, valid } = submission;
    let path: string | undefined;
    let created;
    try {
      created = await firstSave({
        draft,
        remote,
        submitted: text,
        current: valid,
        persist: () => persist(doc.uri, draft),
        async details() {
          const details = await dashboardDetails(remote, draft.ref.id, valid);
          path = details?.path;
          return details;
        },
        beforeWrite,
        rejected: () => files.creationRejected(doc.uri, draft),
      });
    } catch (error) {
      if (path === undefined) throw error;
      await findDashboard(submission, path, error);
      return;
    }
    if (!created) return;

    const { ref, item } = created;
    keepVersion(
      doc,
      { home: draft.home, ref, key: item.key },
      { text, revision: item.revision, config: item.config },
    );
    const managed = await files.adopt(doc.uri, draft, text, ref, item);
    if (draft.calledAs && item.key !== draft.calledAs)
      await together.follow(draft.home, draft.calledAs, item.key);
    const folder = draft.pendingCategory;
    const assigned =
      folder &&
      (await assignCreatedCategory(
        remote,
        ref,
        item,
        folder,
        () => current() === remote,
      ));

    refreshExplorer(draft.kind === "script" && current() === remote);
    adopted();
    if (!doc.isClosed) paint(doc);
    landed({
      doc,
      remote,
      ref,
      submitted: text,
      loaded: true,
      newer: editedSince(managed, doc, text),
      first: true,
    });
    if (folder && !assigned)
      void window.showWarningMessage(
        t(
          "Created {0} on {1}, but couldn't confirm its category “{2}”. Refresh Home and use Change Category if needed.",
          ref.id,
          homeName(remote),
          folder.name,
        ),
      );
    return item.key;
  }

  // A new dashboard can be there after an error. Its address tells.
  async function findDashboard(
    { doc, draft, remote, text }: Submission,
    path: string,
    error: unknown,
  ) {
    const code = errorCode(error) ?? "";
    const failed = dashboardMayExist.includes(code);
    if (!failed && code !== "uncertain_create") throw error;

    const outcome = await unanswered({
      doc,
      draft,
      remote,
      submitted: text,
      config: parseDraft(text, draft.kind),
      path,
    });
    // Then Home Assistant said why, and that is worth knowing.
    if (!outcome || (failed && outcome === "unsaved")) throw error;
    refreshExplorer();
    adopted();
  }

  async function publish(submission: Submission) {
    const { doc, draft, remote, text, check } = submission;
    const tracking = files.trackSave(doc.uri, draft);
    let sent = undefined as Sent | undefined;
    try {
      let result;
      try {
        const retain = keepPrevious?.(doc);
        result = await draft.publish(
          api,
          text,
          (_, config, saved) => {
            check();
            if (draft.kind !== "dashboard" && draft.kind !== "scene")
              preserveBlueprintDefaults(
                config.use_blueprint,
                saved.config.use_blueprint,
                draft.original,
                text,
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
        await notPublished(submission, sent, error);
        return;
      }

      if (sent)
        keepVersion(doc, historyItem(draft), {
          ...sent,
          text,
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
        const undo = (!closed || recovered) && draft.recovery?.previous;
        tellNotLoaded(
          submission,
          result.load_error,
          undo ? howToUndo(closed) : undefined,
        );
      }
      landed({
        doc,
        remote,
        ref: draft.ref,
        submitted: text,
        loaded: result.loaded,
        newer: editedSince(draft, closed ? undefined : doc, text),
      });
    } finally {
      tracking.dispose();
    }
  }

  // Goes on where Spook can help. Any other error is for whoever saved.
  async function notPublished(
    { doc, draft, remote, text, version }: Submission,
    sent: Sent | undefined,
    error: unknown,
  ) {
    const code = errorCode(error);
    if (code === "conflict") return conflicting(doc, draft, error);
    if (code === "uncertain_save" && sent) {
      const outcome = await unanswered({
        doc,
        draft,
        remote,
        submitted: text,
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
      code === "invalid_config" &&
      remote === current() &&
      can(remote, "editor.validate") &&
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
  }

  return {
    compare,
    reload,
    async save(doc: TextDocument, draft: Draft, expected?: string) {
      await save(doc, draft, { expected });
    },
    // The merge asked about the comments. Nobody typed the text it made, so
    // whether every field in it fits is still to be asked.
    async saveMerged(doc: TextDocument, draft: Draft, text: string) {
      await save(doc, draft, {
        expected: text,
        reviewed: { text, fields: false },
      });
    },
    restorePrevious,
    seeChange,
    // Without the notes: a merge already wrote the text that it saves.
    confirmLosses: async (draft: Draft, text: string) =>
      (await roundTrip.confirm(draft, text, false)) === true,
  };
}

function howToUndo(closed: boolean) {
  return closed
    ? t(
        "Reopen the item and run Spook: Undo Last Save… to compare and restore locally.",
      )
    : t("Run Spook: Undo Last Save… to compare and restore locally.");
}

function tellNotLoaded(
  { draft, remote }: Submission,
  reason: string | null | undefined,
  guidance: string | undefined,
) {
  void window.showWarningMessage(
    t(
      "Saved {0} to {1}, but Home Assistant did not confirm that it loaded. The version before it may still be running.",
      draft.ref.id,
      homeName(remote),
    ) +
      " " +
      (reason ?? "") +
      (guidance ? " " + guidance : ""),
  );
}
