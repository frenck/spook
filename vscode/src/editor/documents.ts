import { type ExtensionContext, window, workspace } from "vscode";

import type { Away } from "../connection/away.ts";
import type { Remote } from "../connection/session.ts";
import { followTour } from "../connection/tour.ts";
import { tellSidebar } from "./away-notice.ts";
import { registerBlueprints } from "./features/blueprints.ts";
import { registerChecks } from "./features/checks.ts";
import { registerConfigurationFiles } from "./features/configuration.ts";
import { registerCopilot } from "./features/copilot.ts";
import { registerDrafts } from "./features/drafts.ts";
import { registerDryRuns } from "./features/dry-runs.ts";
import { registerExplore } from "./features/explore.ts";
import { registerItems } from "./features/items.ts";
import { registerRuns } from "./features/runs.ts";
import { registerSaving } from "./features/saving.ts";
import { registerSearching } from "./features/search.ts";
import { type Options, registerShared } from "./features/shared.ts";
import { registerSidebar } from "./features/sidebar.ts";
import { registerTargets } from "./features/targets.ts";
import { registerTemplates } from "./features/templates.ts";
import { registerWriting } from "./features/writing.ts";
import { registerYaml } from "./features/yaml.ts";
import { lineEnds } from "./live/line-ends.ts";

// Everything about YAML, in groups of features that belong together. Two orders
// matter here, and people see both.
export function registerDocuments(context: ExtensionContext, options: Options) {
  const shared = registerShared(context, options, (draft, item, told) => {
    // A save without an answer has its own look at the home first.
    if (!saving.unanswered.unconfirmed(draft))
      saving.revisions.noticed(draft, item, told);
  });
  const { home, files, linked, contextKeys, recent } = shared;
  const { current } = home;

  // VS Code shows hovers and suggestions by who registered first, so a group
  // that moves here moves on the screen as well. Some need one that comes later:
  // they get a function, for when that one is there.
  const ends = lineEnds();
  const dryRuns = registerDryRuns(shared);
  const { editorTools } = registerCopilot(shared, dryRuns, (uri) =>
    runs.recordings.snapshot(uri),
  );
  const targets = registerTargets(shared, ends);
  const checks = registerChecks(shared, ends);
  const drafts = registerDrafts(shared, dryRuns, () => saving);
  const templates = registerTemplates(shared, {
    runs: () => runs,
    explore: () => explore,
  });
  const yaml = registerYaml(shared);
  const runs = registerRuns(shared, () => explore);
  const configuration = registerConfigurationFiles(shared, {
    targets,
    checks,
    yaml,
    templates,
  });
  const tour = followTour(context, shared.recognized);
  const saving = registerSaving(shared, {
    dryRuns,
    checks,
    drafts,
    tour,
    activeDraftChanged,
  });
  const searching = registerSearching(
    shared,
    { targets, configuration },
    () => explore,
  );
  const items = registerItems(
    shared,
    { drafts, saving, runs, searching },
    { sidebar: () => sidebar, explore: () => explore },
  );
  const sidebar = registerSidebar(shared, { items, runs, yaml }, () => explore);
  const blueprints = registerBlueprints(shared, configuration);
  const explore = registerExplore(shared, { configuration, runs, searching });
  registerWriting(shared, { templates, drafts, searching }, ends);

  // Who hears of the home, one after the other. The lists of the sidebar ask
  // first, as those are on the screen. The targets come last: they can ask the
  // home again for what the others just read.
  home.follow(
    [
      sidebar,
      searching,
      configuration,
      explore,
      dryRuns,
      templates,
      runs,
      blueprints,
      checks,
      yaml,
      drafts,
      saving,
      targets,
    ].map(({ follower }) => follower),
  );

  function activeDraftChanged() {
    contextKeys.updateTemplate();
    const doc = window.activeTextEditor?.document;
    const draft = doc && files.lookup(doc.uri);
    void saving.revisions.recall(doc);
    blueprints.ownBlueprint.tell();
    contextKeys.updateDraft(doc);
    if (draft && !draft.isNew && draft.home === current()?.home)
      void recent.record(draft.home, draft.ref);
  }
  activeDraftChanged();

  context.subscriptions.push(
    window.onDidChangeActiveTextEditor(activeDraftChanged),
    window.onDidChangeTextEditorSelection(({ textEditor }) => {
      if (textEditor !== window.activeTextEditor) return;
      linked.updateTopics();
      contextKeys.updateTemplate();
    }),
    home,
  );

  return {
    // A home connected, dropped out, or was left.
    updateLiveHome(remote?: Remote, lost?: Away) {
      tellSidebar(lost);
      home.update(remote, lost);
    },
    depart: drafts.depart,
    keepBoth: files.keepBoth,
    assistanceContext() {
      const doc = window.activeTextEditor?.document;
      const draft = doc && files.lookup(doc.uri);
      const folder =
        doc &&
        linked.activeConfiguration() &&
        workspace.getWorkspaceFolder(doc.uri);
      const remote = current();
      const ownerConnected =
        !!remote &&
        (draft
          ? draft.home === remote.home
          : folder
            ? linked.linked(folder)
            : doc?.uri.scheme === "spook-trace" &&
              runs.recordings.snapshot(doc.uri)?.home === remote.home);
      return {
        ownerConnected,
        editorTools,
        configuration: linked.activeConfiguration(),
        topics: [
          ...(draft ? [draft.kind] : linked.activeTopics().split(" ")),
          ...(contextKeys.inTemplate() ? ["template"] : []),
        ],
        unpublished:
          !!draft && (draft.isNew || draft.original !== doc.getText()),
      };
    },
    async hasDrafts(address?: string) {
      return configuration.folders.unsaved(address) || files.hasDrafts(address);
    },
  };
}
