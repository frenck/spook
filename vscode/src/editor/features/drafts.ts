import { env, UIKind } from "vscode";

import { draftDeparture } from "../drafts/departure.ts";
import { documentSync } from "../drafts/document-sync.ts";
import { registerMerge } from "../drafts/merge-editor.ts";
import { draftRecovery } from "../drafts/recovery-editor.ts";
import { registerInspection } from "../inspection/inspect-editor.ts";
import type { HomeFollower } from "../live-home.ts";
import { oldDraftNotice } from "../workspace/changes/old-draft.ts";
import { registerLocalDrafts } from "../workspace/changes/view.ts";
import {
  documentCommands,
  openCommand,
} from "../workspace/document-commands.ts";
import type { registerDryRuns } from "./dry-runs.ts";
import type { registerSaving } from "./saving.ts";
import type { Shared } from "./shared.ts";

// The drafts of this workspace: which there are, what the home has by now, and
// how the two come together again.
export function registerDrafts(
  {
    context,
    api,
    home: { current, away, dataFor },
    files,
    linked,
    opening: { choose, openReference },
    refreshNavigation,
    inStudio,
  }: Shared,
  { differences }: ReturnType<typeof registerDryRuns>,
  saving: () => ReturnType<typeof registerSaving>,
) {
  const { lookup, persist } = files;
  const inspection = registerInspection(context, api, current);
  const localDrafts = registerLocalDrafts(context, files, current, api, {
    away,
    keptInBrowser: !!inStudio && env.uiKind === UIKind.Web,
  });
  const oldDraft = oldDraftNotice(context, files, current);
  const sync = documentSync(context, {
    api,
    lookup,
    changed: files.changed,
    stopInspection: inspection.changed,
    showChange: (doc, draft, before) =>
      saving().edits.seeChange(doc, draft, before),
    conflictChanged() {
      localDrafts.refresh();
      oldDraft.refresh();
      refreshNavigation();
    },
    retirePrevious: files.retirePrevious,
    unconfirmed: (draft) => saving().unanswered.unconfirmed(draft),
    settled: (doc, draft) => persist(doc.uri, draft),
    gone: (draft, issue, justNow) =>
      saving().revisions.gone(draft, issue, justNow),
  });

  const recovery = draftRecovery(
    files,
    inspection.changed,
    differences,
    dataFor,
  );
  const { depart, writing } = draftDeparture(files, recovery.pick);
  const merge = registerMerge(context, {
    api,
    current,
    lookup,
    comparison: files.comparison,
    persist,
    stopInspection: inspection.changed,
    confirm: (draft, text) => saving().edits.confirmLosses(draft, text),
    save: (doc, draft, text) =>
      writing(draft.home, () => saving().edits.saveMerged(doc, draft, text)),
  });

  const { command, onDraft } = documentCommands(
    files,
    current,
    (remote, ref, renameTarget) =>
      openReference(
        remote,
        ref,
        renameTarget && { key: renameTarget.savedKey, reveal: false },
      ),
    sync.display,
    linked.activeConfiguration,
  );
  // One that changes something in the home. Signing out waits for it.
  const writeCommand = (name: string, action: Parameters<typeof command>[1]) =>
    command(name, (doc, draft, named) =>
      writing(draft.home, () => action(doc, draft, named)),
    );

  context.subscriptions.push(
    openCommand("openDocument", choose),
    openCommand("openAutomation", () => choose("automation")),
    openCommand("openScript", () => choose("script")),
    openCommand("openScene", () => choose("scene")),
    openCommand("openDashboard", () => choose("dashboard")),
    openCommand("localDrafts", recovery.pick),
    command("revertLocal", recovery.revertLocal),
    command("inspect", inspection.start),
    command("seeChange", sync.seeChange),
    command("resolveChanges", merge.resolve),
  );

  const follower: HomeFollower = {
    changeHome({ remote }) {
      inspection.stop();
      localDrafts.refresh();
      oldDraft.refresh();
      sync.changeHome(remote);
    },
    homeStarted() {
      localDrafts.refresh();
    },
    heard(type, event) {
      localDrafts.incoming(type, event);
      sync.refresh(type, event);
    },
  };

  return {
    follower,
    inspection,
    sync,
    recovery,
    merge,
    depart,
    writing,
    command,
    writeCommand,
    onDraft,
  };
}
