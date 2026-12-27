import { window } from "vscode";

import type { followTour } from "../../connection/tour.ts";
import { registerCompetingEdits } from "../configuration/source/competing.ts";
import { deletedItems } from "../drafts/deleted.ts";
import { earlierVersions } from "../drafts/history/earlier-versions.ts";
import { puttingBack } from "../drafts/history/put-back.ts";
import { type Landed, saveLanding } from "../drafts/landing.ts";
import { lostSaves } from "../drafts/lost-save.ts";
import { offlineSaves } from "../drafts/offline.ts";
import { previousRevisions } from "../drafts/previous.ts";
import { draftEdits } from "../drafts/save-editor.ts";
import type { HomeFollower } from "../live-home.ts";
import { registerAutomationSwitch } from "../workspace/switch-automation.ts";
import type { registerChecks } from "./checks.ts";
import type { registerDrafts } from "./drafts.ts";
import type { registerDryRuns } from "./dry-runs.ts";
import type { Shared } from "./shared.ts";

type Groups = {
  dryRuns: ReturnType<typeof registerDryRuns>;
  checks: ReturnType<typeof registerChecks>;
  drafts: ReturnType<typeof registerDrafts>;
  tour: ReturnType<typeof followTour>;
  // Something else is open, or the same draft is about something else now.
  activeDraftChanged: () => void;
};

// Saving to the home, and all that can follow: a save without an answer, one
// that has to wait, and the versions from before.
export function registerSaving(
  {
    context,
    api,
    home,
    files,
    linked,
    relinked,
    opening: { openReference },
    keeper,
    connectLinked,
  }: Shared,
  { dryRuns, checks, drafts, tour, activeDraftChanged }: Groups,
) {
  const { current, away, dataFor, sameVisit } = home;
  const { lookup } = files;
  const { inspection, sync, merge, recovery, command, writeCommand } = drafts;

  const competing = registerCompetingEdits(
    context,
    current,
    linked.linked,
    files,
  );
  relinked.event(competing.refresh);

  const revisions = previousRevisions(lookup, sync.display, keeper);
  const deleted = deletedItems(files.openNew, sameVisit);
  const putBack = puttingBack({
    api,
    files,
    stopInspection: inspection.changed,
    changed: sync.display,
    sameVisit,
  });
  context.subscriptions.push(
    revisions,
    earlierVersions({
      api,
      files,
      current,
      away,
      keeper,
      openDraft: (remote, ref, key) =>
        openReference(remote, ref, { key, reveal: false }),
      putBack,
      deleted,
      sameVisit,
    }),
  );

  const landing = saveLanding(context, current, lookup, () =>
    automationSwitch.display(),
  );
  const automationSwitch = registerAutomationSwitch(
    context,
    current,
    lookup,
    landing.saysOff,
  );
  function landed(save: Landed) {
    tour.published();
    landing.show(save);
  }
  const unanswered = lostSaves({
    api,
    files,
    current,
    away,
    landed,
    keepPrevious: revisions.keepPrevious,
    keepVersion: revisions.saved,
    settled() {
      activeDraftChanged();
      sync.refresh();
    },
  });
  const offline = offlineSaves(current, away, connectLinked);

  const edits = draftEdits({
    landed,
    combine: merge.combine,
    unanswered(save) {
      // An earlier save that did arrive says nothing about this one.
      landing.clear();
      return unanswered.sent(save);
    },
    kept: offline.kept,
    keepPrevious: revisions.keepPrevious,
    keepVersion: revisions.saved,
    findVersion: revisions.find,
    putBack,
    dataFor,
    globalState: context.globalState,
    api,
    files,
    current,
    refreshExplorer: (scriptChanged) => home.saved(!!scriptChanged),
    adopted: activeDraftChanged,
    stopInspection: inspection.changed,
    paint: checks.live.paint,
    rejected: checks.validation.rejected,
    beforeWrite: competing.beforeWrite,
    compareOriginal: recovery.compareOriginal,
    summary: dryRuns.differences,
    tryNow: dryRuns.tryCompared,
  });

  context.subscriptions.push(
    writeCommand("saveDocument", async (doc, draft, named) => {
      await edits.save(doc, draft);
      if (named) void offline.offer(draft);
    }),
    command("compareDocument", edits.compare),
    command("reloadDocument", edits.reload),
    writeCommand("restorePrevious", edits.restorePrevious),
    command(
      "validateDraft",
      checks.validation.manual,
      checks.fileValidation.manual,
    ),
  );

  const follower: HomeFollower = {
    leave(address) {
      revisions.clear(address);
      unanswered.clear();
    },
    changeHome() {
      competing.refresh();
      void revisions.recall(window.activeTextEditor?.document);
      landing.refresh();
      automationSwitch.refresh();
    },
    homeChanged: ({ remote }) => unanswered.changeHome(remote),
    homeStarted: unanswered.changeHome,
  };

  return { follower, competing, revisions, deleted, unanswered, edits };
}
