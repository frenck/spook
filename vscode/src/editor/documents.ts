import {
  commands,
  env,
  type ExtensionContext,
  type TextDocument,
  UIKind,
  window,
  workspace,
} from "vscode";

import type { Away } from "../connection/away.ts";
import type { ConnectionHost } from "../connection/controller.ts";
import type { SavedPlace } from "../connection/handoff.ts";
import type { Remote } from "../connection/session.ts";
import { followTour } from "../connection/tour.ts";
import { t } from "../i18n.ts";
import { registerReview } from "../reviews/prompt.ts";
import { registerActionBrowser } from "./actions/action-browser.ts";
import { registerRecipes } from "./automations/recipe-editor.ts";
import { tellAway, tellSidebar } from "./away-notice.ts";
import { registerBlueprintAuthoring } from "./blueprints/authoring.ts";
import { registerBlueprintEditing } from "./blueprints/edit.ts";
import { renderInputTarget } from "./blueprints/input-hover.ts";
import { managedInputTarget } from "./blueprints/input-target.ts";
import { registerMakeBlueprint } from "./blueprints/make/command.ts";
import { registerOwnBlueprint } from "./blueprints/own/command.ts";
import { registerBlueprintPreview } from "./blueprints/preview/command.ts";
import { homeBlueprint } from "./blueprints/preview/source.ts";
import { registerActionCompletion } from "./completion/action-completion.ts";
import { registerRequiredInputs } from "./completion/required-editor.ts";
import type { ResolveSource } from "./completion/source.ts";
import { registerConfigHelperHint } from "./configuration/config-helper.ts";
import { registerConfiguration } from "./configuration/configuration-editor.ts";
import { registerLinkedEditor } from "./configuration/linked-editor.ts";
import { openReportedLocation } from "./configuration/reported-location.ts";
import { registerCompetingEdits } from "./configuration/source/competing.ts";
import { configurationProjects, folderOf } from "./configuration/workspace.ts";
import { registerConfigurationFolders } from "./configuration-folder/register.ts";
import { registerCopilotActions } from "./copilot/actions.ts";
import { registerProposalReview } from "./copilot/proposal.ts";
import { registerEditorTools } from "./copilot/tools.ts";
import { showGeneratedDashboard } from "./dashboards/dashboard-browser.ts";
import { draftRoutes } from "./dashboards/dashboard-navigation.ts";
import { registerDashboardEditing } from "./dashboards/editing/editor.ts";
import { registerViewRename } from "./dashboards/editing/rename-editor.ts";
import { registerDashboardReview } from "./dashboards/editing/review.ts";
import { registerDashboardPreview } from "./dashboards/live-preview/live-preview.ts";
import { registerDashboardNavigation } from "./dashboards/navigation.ts";
import { registerNavigationChecks } from "./dashboards/navigation-checks.ts";
import { registerDraftLinks } from "./dashboards/route-references.ts";
import { registerDashboardViews } from "./dashboards/view-commands.ts";
import { registerDiagnostics } from "./diagnostics/diagnostics.ts";
import { repairSelection } from "./diagnostics/repair-selection.ts";
import { registerCreation } from "./drafts/create-editor.ts";
import { deletedItems } from "./drafts/deleted.ts";
import { draftDeparture } from "./drafts/departure.ts";
import { documentSync } from "./drafts/document-sync.ts";
import { type DocumentRef, type EditorAPI } from "./drafts/draft.ts";
import { earlierVersions } from "./drafts/history/earlier-versions.ts";
import type { VersionKeeper } from "./drafts/history/keeper.ts";
import { puttingBack } from "./drafts/history/put-back.ts";
import { type Landed, saveLanding } from "./drafts/landing.ts";
import { lostSaves } from "./drafts/lost-save.ts";
import { documentManagement } from "./drafts/manage-editor.ts";
import { registerMerge } from "./drafts/merge-editor.ts";
import { offlineSaves } from "./drafts/offline.ts";
import { previousRevisions } from "./drafts/previous.ts";
import { draftRecovery } from "./drafts/recovery-editor.ts";
import { draftEdits } from "./drafts/save-editor.ts";
import { registerTryHover } from "./dry-run/alias-hover.ts";
import { registerTry } from "./dry-run/command.ts";
import { sourceEntity } from "./explore/entity-at.ts";
import { registerEntities } from "./explore/entity-editor.ts";
import { inspectAttributes } from "./explore/inspection/inspector.ts";
import { revealEvidence } from "./explore/xray/reveal.ts";
import { registerHelperCreation } from "./helpers/create.ts";
import { registerHelperHints } from "./helpers/hints.ts";
import { type HomeData, homeData, watchHome } from "./home/home-data.ts";
import { attributeTarget } from "./hover/attribute-link.ts";
import { registerDocumentation } from "./hover/hover-markdown.ts";
import { registerNoteHover } from "./hover/note-hover.ts";
import { registerIconExplorer } from "./icons/icon-explorer.ts";
import { registerInspection } from "./inspection/inspect-editor.ts";
import { lineEnds } from "./live/line-ends.ts";
import { registerLiveEditor } from "./live/live-editor.ts";
import { registerMenuNames } from "./menu-names.ts";
import { registerBlueprintLinks } from "./navigation/blueprint/links.ts";
import { registerDefinitions } from "./navigation/definitions.ts";
import {
  entityNavigation,
  type ResolveInput,
} from "./navigation/entities/navigation.ts";
import { registerEntitySummary } from "./navigation/entities/summary.ts";
import { showSaved } from "./navigation/saved-place.ts";
import { folderOfHome, studioFolder } from "./operations/home-folder.ts";
import { registerOperations } from "./operations/operations.ts";
import { registerOutline } from "./outline/outline.ts";
import { practiceHome, practiceRemote } from "./practice/hallway.ts";
import { practiceUri, registerPractice } from "./practice/practice.ts";
import { underCursor } from "./run-now/in-file.ts";
import { registerRunNow } from "./run-now/register.ts";
import { managedCounterpart } from "./runs/debug/counterpart.ts";
import { registerDebugger } from "./runs/debug/editor.ts";
import { registerEntityInvestigation } from "./runs/entity-investigation.ts";
import { keepMoreRuns } from "./runs/keep-more-runs.ts";
import { registerRecentRuns } from "./runs/recent-runs.ts";
import { registerHistory } from "./runs/run-history.ts";
import type { RunItem } from "./runs/run-list.ts";
import { registerRunTimeline } from "./runs/timeline.ts";
import { registerSceneRoom } from "./scenes/register.ts";
import { isScratch } from "./scratchpad/address.ts";
import { registerScratchpad } from "./scratchpad/register.ts";
import { draftCatalog } from "./scripts/draft-catalog.ts";
import { scriptAction } from "./scripts/identities.ts";
import { impactLocations } from "./search/impact-locations.ts";
import { registerSearch } from "./search/search-editor.ts";
import { registerAutomationSimulation } from "./simulation/simulation.ts";
import { registerSummary } from "./summary/above.ts";
import { registerTargetInsertion } from "./target-insertion/target-editor.ts";
import { registerAudit } from "./targets/audit-editor.ts";
import { registerIgnore } from "./targets/ignore/ignore-editor.ts";
import { fileItems } from "./targets/ignore/items.ts";
import { registerMissingReplacement } from "./targets/missing/editor.ts";
import { registerTargetNames } from "./targets/names/provider.ts";
import { registerReplacement } from "./targets/refactor/command.ts";
import { registerTargetProblems } from "./targets/target-problems.ts";
import { registerTemplateInspection } from "./templates/inspect.ts";
import { registerInspectionActions } from "./templates/inspection-actions.ts";
import {
  registerTryMacro,
  tryMacroCommand,
  tryMacroTitle,
} from "./templates/macros/try-editor.ts";
import { registerTemplateSnippets } from "./templates/snippets/provider.ts";
import { isJinjaFile } from "./templates/source.ts";
import { userOpener } from "./used-by/open-user.ts";
import { registerUsedBy } from "./used-by/register.ts";
import { registerFileValidation } from "./validation/file-validation.ts";
import { registerInlineDiagnostics } from "./validation/inline/diagnostics.ts";
import { registerValidation } from "./validation/validation-editor.ts";
import { registerAliasHover } from "./why/alias-hover.ts";
import { showLine } from "./why/line.ts";
import { registerWhy } from "./why/register.ts";
import { registerFolderEdits } from "./workspace/categories/edit.ts";
import { registerCategoryChange } from "./workspace/change-category.ts";
import { oldDraftNotice } from "./workspace/changes/old-draft.ts";
import { registerLocalDrafts } from "./workspace/changes/view.ts";
import {
  documentCommands,
  openCommand,
} from "./workspace/document-commands.ts";
import { registerFiles } from "./workspace/draft-files.ts";
import { editorContext } from "./workspace/editor-context.ts";
import { registerExplorer } from "./workspace/home-explorer.ts";
import {
  pickDashboardIcon,
  registerIconChange,
} from "./workspace/icons/change-icon.ts";
import { registerLabelChange } from "./workspace/labels/change-labels.ts";
import {
  openInHomeAssistant,
  savedItems,
} from "./workspace/open-in-home-assistant.ts";
import { documentOpening } from "./workspace/opening.ts";
import type { recentDocuments } from "./workspace/recent.ts";
import { registerAutomationSwitch } from "./workspace/switch-automation.ts";
import { registerWritingHelp } from "./writing-help.ts";
import { finishesLines } from "./yaml/line-end/typing.ts";
import { ownChanges } from "./yaml/typing/own-changes.ts";
import { registerYamlEditor } from "./yaml/yaml-editor.ts";

declare const __SPOOK_MARKETPLACE__: boolean;

type Options = {
  home: EditorAPI;
  select: () => Promise<Remote | undefined>;
  startup: (() => Promise<unknown>) | undefined;
  connectLinked: (home: string) => Promise<Remote | undefined>;
  recent: ReturnType<typeof recentDocuments>;
  keeper: VersionKeeper;
  handoff?: ConnectionHost["registerHandoff"];
  welcomeVisible?: (visible: boolean, source?: string) => void;
  inStudio?: boolean;
};

export function registerDocuments(
  context: ExtensionContext,
  {
    home,
    select,
    startup,
    connectLinked,
    recent,
    keeper,
    handoff,
    welcomeVisible,
    inStudio = false,
  }: Options,
) {
  let connected: Remote | undefined;
  let away: Away | undefined;
  let data: HomeData | undefined;
  let editorData: HomeData | undefined;
  let scriptVersion = 0;
  let stopWatching: (() => void) | undefined;
  const current = () => connected;
  // Signing out, another account or another home starts a new visit. What a
  // message still holds from the one before is not to be used any more.
  let visit = 0;
  function sameVisit() {
    const from = visit;
    return () => from === visit;
  }
  const api: EditorAPI = {
    ...home,
    // A save without an answer has its own look at the home first.
    noticed(draft, item, told) {
      if (!unanswered.unconfirmed(draft)) revisions.noticed(draft, item, told);
    },
  };
  const files = registerFiles(context, api, startup);
  const {
    attach,
    sourceUri,
    referenceUri,
    persist,
    comparison,
    lookup,
    mounted,
    changed,
  } = files;
  const projects = configurationProjects();
  if (typeof __SPOOK_MARKETPLACE__ !== "undefined" && __SPOOK_MARKETPLACE__)
    registerReview(
      context,
      async (doc) => {
        if (doc.uri.scheme === "spook") return !!lookup(doc.uri);
        return !!(await projects.get(doc))?.current();
      },
      true,
    );
  registerConfigHelperHint(
    context,
    async (doc) => !!(await projects.get(doc))?.current(),
  );
  const refreshNavigation = registerNavigationChecks(context, projects, lookup);
  function refreshConfiguration() {
    refreshNavigation();
    refreshOutline(away);
    targets.refreshConfiguration();
    yaml.refreshConfiguration();
    recount?.();
    hints.refresh();
  }
  let recheckFiles: (() => void) | undefined;
  let recount: (() => void) | undefined;
  const linked = registerLinkedEditor(
    context,
    projects,
    current,
    select,
    () => {
      fileValidation.reset();
      live.stopFiles();
      live.refreshFiles();
      entities.refreshLinks();
      competing.refresh();
      recheckFiles?.();
      refreshConfiguration();
      names.refresh();
    },
    connectLinked,
  );
  const { openReference, openSelection, choose, openWritten, reopenDraft } =
    documentOpening({ api, files, current, linked, recent });
  const contextKeys = editorContext(lookup, linked.activeConfiguration);
  const updateSimulation = registerAutomationSimulation(context, {
    current,
    lookup,
    source: projects.get,
  });
  const differences = registerSummary();
  context.subscriptions.push(differences);
  // What it would do now, asked from the summary above a difference.
  const tryCompared: typeof tryNow.compare = async (doc, suggested) => {
    if (away) return tellAway(away);
    await tryNow.compare(doc, suggested);
  };
  const stageProposal = registerProposalReview(context, {
    sameVisit,
    summary: differences,
    homeOf(doc) {
      if (lookup(doc.uri)) return dataFor(doc);
      const folder = folderOf(doc.uri);
      return folder && linked.linked(folder) ? data : undefined;
    },
    tryNow: tryCompared,
    lookup,
    source: projects.get,
  });
  const editorTools = registerEditorTools(context, {
    stageProposal,
    trace: (uri) => recordings.snapshot(uri),
    current,
    lookup,
    source: projects.get,
    linked: linked.linked,
  });
  registerCopilotActions(context, {
    lookup,
    configuration: linked.activeConfiguration,
    dashboard: linked.activeDashboard,
    topics: linked.activeTopics,
    tools: editorTools,
  });
  const competing = registerCompetingEdits(
    context,
    current,
    linked.linked,
    files,
  );
  registerBlueprintLinks(context, projects, linked.linked, lookup, current);
  const ignores = registerIgnore(context, lookup, (doc) =>
    fileItems({ projects, linked: linked.resolve }, doc),
  );
  const helpers = registerHelperCreation(context, {
    current,
    away: () => away,
    data: () => data,
    sameVisit,
  });
  const targets = registerTargetProblems(
    context,
    lookup,
    dataFor,
    linked.resolve,
    helpers.offer,
  );
  const hints = registerHelperHints(context, lookup, linked.resolve);
  const clearMissing = registerMissingReplacement(context, targets);
  // Before the other hovers: what comes first here goes below them.
  context.subscriptions.push(registerNoteHover(targets.resolve, lookup));
  registerAliasHover(context, targets.resolve, lookup);
  context.subscriptions.push(
    registerTryHover(() => data, { lookup, resolve: linked.resolve }),
  );
  const ends = lineEnds();
  const names = registerTargetNames(targets.resolve, ends, () => away);
  registerRecipes(context, async (doc, forId) => {
    const draft = lookup(doc.uri);
    const source = draft ? undefined : await projects.get(doc);
    if (source && !source.current()) return;
    const kind = draft?.kind ?? source?.data.domain(source.path);
    if (kind === "automation" || kind === "script")
      return {
        type: kind,
        single: !!draft || source?.data.area(source.path) === "script:named",
      };
    if (source && (!kind || (forId && kind === "template"))) {
      const area = source.data.area(source.path);
      if (kind === "template" && area !== "template") return;
      if (!forId && area === "scene") return;
      return {
        type: "package",
        single: false,
        file: area ? { area, path: source.path } : undefined,
      };
    }
  });
  const moveFile = registerCategoryChange(context, current, lookup);
  const updateTree = registerExplorer(context, {
    lookup,
    store: recent,
    open: (remote, ref, preview) =>
      openReference(remote, ref, { reveal: { preview } }),
    move: moveFile,
    watchDocument: (remote, id) => entities.addWatch(remote, id),
    showGenerated: (remote, id) => showGeneratedDashboard(remote, id, current),
    inspectScene: (remote, id) => entities.inspectReference(remote, id),
    async openSceneFile(remote, ref, file, preview) {
      await openSelection({ home: remote.home, ref, file }, undefined, preview);
    },
  });

  function refreshExplorer() {
    updateTree(connected, data?.icons, away);
    updateRuns(away);
    mounted.update(connected);
  }

  const refreshDebugger = registerDebugger(
    context,
    current,
    lookup,
    async (remote, doc, cursor) => {
      const source = await projects.get(doc);
      if (!source || source.data.limited) return;
      const valid = () =>
        source.current() &&
        current() === remote &&
        linked.linked(source.folder);
      if (!valid()) return;
      const match = await managedCounterpart(
        remote,
        source.data.symbols,
        source.path,
        doc.offsetAt(cursor),
        cursor.line,
      );
      if (!valid()) return;
      if ("message" in match) return match;
      return {
        ref: match.ref,
        open: (selected: () => boolean) =>
          openReference(remote, match.ref, {
            key: match.key,
            valid: () => selected() && valid(),
          }),
      };
    },
  );
  const live = registerLiveEditor(context, lookup, linked.resolve, ends);
  const fileValidation = registerFileValidation(
    context,
    current,
    linked.resolve,
  );
  const validation = registerValidation(context, lookup, current, dataFor);
  const inspection = registerInspection(context, api, current);
  const drafts = registerLocalDrafts(context, files, current, api, {
    away: () => away,
    keptInBrowser: inStudio && env.uiKind === UIKind.Web,
  });
  const oldDraft = oldDraftNotice(context, files, current);
  const sync = documentSync(context, {
    api,
    lookup,
    changed,
    stopInspection: inspection.changed,
    showChange: (doc, draft, before) => seeChange(doc, draft, before),
    conflictChanged() {
      drafts.refresh();
      oldDraft.refresh();
      refreshNavigation();
    },
    retirePrevious: files.retirePrevious,
    unconfirmed: (draft) => unanswered.unconfirmed(draft),
    settled: (doc, draft) => persist(doc.uri, draft),
    gone: (draft, issue, justNow) => revisions.gone(draft, issue, justNow),
  });
  const merge = registerMerge(context, {
    api,
    current,
    lookup,
    comparison,
    persist,
    stopInspection: inspection.changed,
    confirm: (draft, text) => confirmLosses(draft, text),
    save: (doc, draft, text) =>
      writing(draft.home, () => saveMerged(doc, draft, text)),
  });

  function dataFor(doc: TextDocument) {
    if (connected && lookup(doc.uri)?.home === connected.home)
      return editorData;
  }
  const resolveSource: ResolveSource = async (doc, offset) => {
    if (doc.uri.scheme !== "spook") return linked.at(doc, offset);
    const draft = lookup(doc.uri);
    if (!draft) return;
    const version = doc.version;
    const home = dataFor(doc);
    const scripts = scriptVersion;
    return {
      data: home,
      readBlueprint: home && connected ? homeBlueprint(connected) : undefined,
      kind: draft.kind,
      text: doc.getText(),
      start: 0,
      current: () =>
        !doc.isClosed &&
        version === doc.version &&
        dataFor(doc) === home &&
        scripts === scriptVersion &&
        lookup(doc.uri) === draft,
    };
  };
  // A .jinja file is a template without YAML around it, so only what knows
  // templates gets to see it.
  const resolveTemplate: ResolveSource = async (doc, offset) => {
    if (isScratch(doc.uri)) return scratchSource(doc);
    return isJinjaFile(doc.uri.path)
      ? linked.template(doc)
      : resolveSource(doc, offset);
  };
  // A scratch is about the home that is connected, whichever that is.
  function scratchSource(doc: TextDocument) {
    const { version } = doc;
    const home = data;
    return {
      jinja: true,
      text: doc.getText(),
      start: 0,
      data: home,
      ...scratchpad.sourceOf(doc),
      current: () => !doc.isClosed && version === doc.version && data === home,
    };
  }
  const updateDashboardPreview = registerDashboardPreview(
    context,
    current,
    resolveSource,
    (doc) => lookup(doc.uri)?.original,
  );
  registerTargetInsertion(context, current, resolveSource);
  const clearTemplates = registerTemplateInspection(
    context,
    current,
    async (doc, offset) =>
      isScratch(doc.uri) ? scratchSource(doc) : resolveSource(doc, offset),
  );
  const scratchpad = registerScratchpad(context, {
    current,
    away: () => away,
    resolve: resolveSource,
    async pick(remote, doc, offset, domain, valid) {
      const draft = lookup(doc.uri);
      let file;
      if (draft) {
        if (draft.home !== remote.home || draft.isNew || draft.accessIssue)
          return;
        file = draft;
      } else {
        const source = await projects.get(doc);
        if (!source || source.data.limited || !valid()) return;
        const match = await managedCounterpart(
          remote,
          source.data.symbols,
          source.path,
          offset,
          doc.positionAt(offset).line,
        );
        if ("message" in match || !source.current()) return;
        file = match;
      }
      if (!valid() || file.ref.kind !== domain) return;
      return recordings.choose(
        doc,
        {
          source: doc.uri,
          home: remote.home,
          domain,
          key: file.key,
          id: file.ref.id,
        },
        undefined,
        "Choose a run to review its available inputs",
      );
    },
  });
  context.subscriptions.push(
    registerInspectionActions(resolveSource),
    scratchpad.hover(resolveTemplate),
  );
  const yaml = registerYamlEditor(
    context,
    lookup,
    dataFor,
    resolveSource,
    linked.forValidation,
    projects,
    () => {
      scriptVersion++;
    },
  );
  const recordings = registerHistory(
    context,
    // A practice run has its own home, next to any connection.
    (home) => (home === practiceHome ? practiceRemote : connected),
    (recording) =>
      recording.home === practiceHome
        ? practice.open()
        : reopenDraft(recording),
    async (home, ref, key) =>
      home === practiceHome ? practiceUri() : sourceUri(home, ref, key),
    lookup,
    {
      matches: (doc, recording) => {
        if (recording.home === practiceHome)
          return doc.uri.toString() === recording.source.toString();
        const draft = lookup(doc.uri);
        return (
          !!draft &&
          !draft.isNew &&
          !draft.accessIssue &&
          draft.home === recording.home &&
          draft.kind === recording.domain &&
          draft.key === recording.key &&
          draft.ref.id === recording.id
        );
      },
      nameOf: (id) => entities.nameOf(id),
      saved: async (home, ref) =>
        home === practiceHome ? undefined : api.open(home, ref),
      edit: editItem,
      keepMore,
    },
  );

  // What Home Assistant loads from a file is changed in that file.
  function editItem(remote: Remote, { domain, id }: RunItem, inFile: boolean) {
    const ref = { kind: domain, id };
    return inFile
      ? openSelection({ home: remote.home, ref, file: {} })
      : openReference(remote, ref);
  }

  function keepMore(
    remote: Remote,
    { domain, id }: RunItem,
    key: string,
    keeps: number,
  ) {
    return keepMoreRuns(
      { domain, id, keeps },
      () => openReference(remote, { kind: domain, id }, { key, reveal: false }),
      (doc) => lookup(doc.uri),
    );
  }

  const practice = registerPractice(
    context,
    current,
    recordings.open,
    (uri) => recordings.snapshot(uri)?.home === practiceHome,
  );
  const refreshTimeline = registerRunTimeline(
    context,
    current,
    lookup,
    recordings.open,
  );
  const refreshOutline = registerOutline(context, resolveSource, current, {
    lookup,
    open: recordings.open,
  });
  const configurationEditor = registerConfiguration(context, projects, {
    onChange: () => {
      live.refreshFiles();
      yaml.refreshFileTemplates();
      refreshConfiguration();
    },
    onRefresh: async () => {
      // Another file can follow from an edit. The one somebody types in moves
      // its names along by itself, so they wait for a pause.
      names.refresh();
      await linked.refreshStatus();
      contextKeys.updateTemplate();
      await fileValidation.refresh();
    },
    onConfigurationCreated: linked.configurationCreated,
    live: linked.resolve,
    current,
  });

  recheckFiles = configurationEditor.recheck;

  const updateHandoff = handoff?.(
    context,
    current,
    openSaved,
    scratchpad.openText,
    { startup, connect: select },
  );

  // Somebody selected Open in VS Code in Home Assistant.
  async function openSaved(
    remote: Remote,
    ref: DocumentRef,
    key: string,
    place?: SavedPlace,
  ) {
    const doc = await openReference(remote, ref, { key, reveal: false });
    if (doc) await showSaved(doc, place);
  }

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
  const recovery = draftRecovery(
    files,
    inspection.changed,
    differences,
    dataFor,
  );
  const { depart, writing } = draftDeparture(files, recovery.pick);
  const writeCommand = (name: string, action: Parameters<typeof command>[1]) =>
    command(name, (doc, draft, named) =>
      writing(draft.home, () => action(doc, draft, named)),
    );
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
      away: () => away,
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
    away: () => away,
    landed,
    keepPrevious: revisions.keepPrevious,
    keepVersion: revisions.saved,
    settled() {
      activeDraftChanged();
      sync.refresh();
    },
  });
  const offline = offlineSaves(current, () => away, connectLinked);
  const {
    save,
    saveMerged,
    compare,
    reload,
    restorePrevious,
    seeChange,
    confirmLosses,
  } = draftEdits({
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
    refreshExplorer(scriptChanged) {
      refreshTimeline();
      usedBy.homeChanged();
      if (scriptChanged) {
        data?.invalidateActions();
        validation.refreshScriptNotes();
        yaml.refreshActions();
        actions.refresh();
      }
      refreshExplorer();
    },
    adopted: activeDraftChanged,
    stopInspection: inspection.changed,
    paint: live.paint,
    rejected: validation.rejected,
    beforeWrite: competing.beforeWrite,
    compareOriginal: recovery.compareOriginal,
    summary: differences,
    tryNow: tryCompared,
  });
  const navigation = draftRoutes(files);
  const inputEntity: ResolveInput = async (doc, position, source, valid) => {
    if (doc.uri.scheme === "spook") {
      const target = await managedInputTarget(doc, position, source, valid);
      return target?.kind === "entity" ? target.id : undefined;
    }
    if (source.blueprintInput && valid())
      return sourceEntity(source, doc.offsetAt(position) - source.start);
  };
  async function inspectConsumer(
    remote: Remote,
    id: string,
    kind: "dashboard" | "entity",
  ) {
    if (kind === "dashboard") await openReference(remote, { kind, id });
    else await entities.inspectReference(remote, id);
  }
  // A row of a view, or a link in a hover.
  const selectedEntity = (node: unknown) =>
    entities.selected(node) ?? attributeTarget(node, data);
  const impact = impactLocations(context, current, inspectConsumer);
  const search = registerSearch(
    context,
    current,
    lookup,
    () => data?.entities(),
    referenceUri,
    {
      files,
      linked,
      homeData: () => data,
      resolve: resolveSource,
      inputEntity,
      blueprints: async (kind) => data?.blueprints(kind) ?? [],
      selected: selectedEntity,
      inspect: inspectConsumer,
      impact: impact.locations,
      fileOf: (path) => configurationFolders.fileOf(path),
    },
  );
  const clearPreviews = registerReplacement(context, {
    current,
    targets,
    projects,
    linked: linked.linked,
    openFiles: search.openFiles,
    files,
  });
  const { rename, remove } = documentManagement(
    api,
    current,
    save,
    search.show,
    (home, ref) => recent.setPinned(home, ref, false),
    (removal) => {
      revisions.deleted(removal);
      deleted.offer(removal);
    },
    competing.beforeWrite,
  );
  const duplicate = registerCreation(context, current, select, files.openNew, {
    lookup,
    members: (node) => entities.sceneMembers(node),
  });
  const updateRuns = registerRecentRuns(
    context,
    current,
    (id) => entities.nameOf(id),
    editItem,
    recordings.open,
    keepMore,
  );
  const actions = registerActionBrowser(
    context,
    resolveSource,
    yaml.refreshActions,
  );
  const icons = registerIconExplorer(context, resolveSource);
  const configurationFolders = registerConfigurationFolders(
    context,
    current,
    startup,
    connectLinked,
    configurationEditor.onFilesChanged,
  );
  const clearBlueprintPreview = registerBlueprintPreview(
    context,
    resolveSource,
  );
  const ownBlueprint = registerOwnBlueprint(context, {
    current,
    away: () => away,
    lookup,
    sameVisit,
  });
  const madeBlueprint = registerMakeBlueprint(context, {
    current,
    away: () => away,
    lookup,
    resolve: resolveSource,
    sameVisit,
    fileOf: configurationFolders.fileOf,
    linked: (folder) => linked.linked(folder),
    studioFolder: () => studioFolder(connected, inStudio),
  });
  const sceneRoom = registerSceneRoom(context, {
    current,
    away: () => away,
    lookup,
  });
  const diagnostics = registerDiagnostics(
    context,
    (location, valid) =>
      openReportedLocation(
        projects,
        linked.linked,
        location,
        valid,
        configurationFolders.fileOf,
      ),
    async (remote, ref, valid) => {
      const selection = await repairSelection(remote, ref);
      if (!valid()) return;
      if (!selection) {
        void window.showInformationMessage(
          t(
            "Spook couldn’t identify a single editable source for this repair. Check the item in Home Assistant.",
          ),
        );
        return;
      }
      await openSelection(selection, valid);
    },
    (visible) => welcomeVisible?.(visible, "spook"),
  );
  const operations = registerOperations(
    context,
    current,
    diagnostics.showLogs,
    async (doc) => {
      const folder = folderOf(doc.uri);
      if (!folder || !linked.linked(folder)) return;
      const source = await projects.get(doc);
      if (source)
        return {
          ...source,
          current: () => source.current() && linked.linked(source.folder),
        };
    },
    () => away,
    {
      folder: (uri) => folderOfHome(uri, connected, linked.linked, inStudio),
      project: projects.forFolder,
    },
  );
  registerDashboardNavigation(context, resolveSource);
  registerLabelChange(context, current, lookup);
  registerFolderEdits(
    context,
    current,
    () => data,
    () => {
      void commands.executeCommand("spook.refreshExplorer");
    },
  );
  registerIconChange(
    context,
    current,
    lookup,
    () => data,
    // A dashboard keeps its icon with the dashboard itself.
    onDraft("changeIcon", (doc, draft) =>
      writing(draft.home, () =>
        pickDashboardIcon(
          doc,
          draft,
          current,
          () => data,
          () => {
            // What was typed in the meantime is kept with the new revision.
            void files.persist(doc.uri, draft).catch(() => undefined);
            refreshExplorer();
          },
        ),
      ),
    ),
    refreshExplorer,
  );
  const investigate = registerEntityInvestigation(
    context,
    current,
    () => data?.entities(),
    (uri) => lookup(uri)?.home,
    recordings.open,
    selectedEntity,
    (id) => entities.nameOf(id),
  );
  const why = registerWhy(current, {
    data: () => data,
    line: (remote, place, valid) =>
      showLine(remote, place, valid, openWritten, (doc) => lookup(doc.uri)),
    open: recordings.open,
  });
  const tryNow = registerTry(current, () => data, {
    lookup,
    resolve: linked.resolve,
  });
  const summary = registerEntitySummary(context, current, (remote, id) =>
    entities.inspectReference(remote, id),
  );
  const definitions = entityNavigation(
    projects,
    linked.linked,
    current,
    resolveSource,
    summary.location,
    inputEntity,
  );
  const entities = registerEntities(context, current, resolveSource, {
    welcomeVisible,
    inputEntity,
    async evidence(remote, owner, target, direct) {
      if (remote !== connected) return;
      const item = await api.open(remote.home, owner);
      if (remote !== connected) return;
      const uri = await attach(remote.home, owner, item);
      if (remote !== connected) return;
      const doc = await files.openRegistered(uri);
      const action = await scriptAction(data, target.id);
      if (remote === connected)
        await revealEvidence(
          doc,
          owner,
          target,
          () => remote === connected,
          direct,
          action,
        );
    },
    original: (uri) => lookup(uri)?.original,
    runs: investigate,
    why: why.ask,
    whyNot: why.askNot,
    automation(uri) {
      const draft = lookup(uri);
      if (draft?.kind === "automation" && !draft.isNew) return draft.ref.id;
    },
    references: search.references,
    open: (remote, ref) => openReference(remote, ref),
    hasFolders: linked.hasFolders,
    linked: linked.linked,
    data: () => data,
    localReferences: linked.references,
    async openDefinition(remote, id, action) {
      if (!data || current() !== remote) return;
      const found = action
        ? await definitions.findScript(remote, action)
        : await definitions.find(remote, data, id);
      if (current() !== remote) return;
      if (!found) {
        void window.showInformationMessage(
          t(
            "Could not match {0} to a single YAML definition in the linked folders.",
            id,
          ),
        );
        return;
      }
      const doc = await workspace.openTextDocument(found.location.uri);
      if (found.current())
        await window.showTextDocument(doc, {
          selection: found.location.range,
          preview: false,
        });
    },
  });
  const usedBy = registerUsedBy({
    current,
    away: () => away,
    data: () => data,
    lookup,
    projects,
    linked: linked.linked,
    open: userOpener({
      current,
      away: () => away,
      lookup,
      openReference: (remote, ref, key) =>
        openReference(remote, ref, { key, reveal: false }),
      openLoaded: (remote, ref, key) =>
        openSelection({ home: remote.home, ref, file: { key } }),
    }),
    macroCommand: { command: tryMacroCommand, title: tryMacroTitle },
  });
  recount = usedBy.refresh;
  const macroTries = registerTryMacro({
    current,
    away: () => away,
    resolve: resolveTemplate,
    entities: entities.leaves,
  });
  function activeDraftChanged() {
    contextKeys.updateTemplate();
    const doc = window.activeTextEditor?.document;
    const draft = doc && lookup(doc.uri);
    void revisions.recall(doc);
    ownBlueprint.tell();
    contextKeys.updateDraft(doc);
    if (draft && !draft.isNew && draft.home === connected?.home)
      void recent.record(draft.home, draft.ref);
  }

  // Home Assistant YAML, with or without a connection.
  const recognized = async (doc: TextDocument) =>
    doc.uri.scheme === "spook"
      ? !!lookup(doc.uri)
      : doc.languageId === "spook-yaml" || !!(await projects.get(doc));

  const tour = followTour(context, recognized);

  // First, so it knows of every edit before the helpers below look at one.
  const own = ownChanges(context.globalState);
  const lines = finishesLines(resolveTemplate, own);

  activeDraftChanged();
  const saved = savedItems(api, files);
  context.subscriptions.push(
    registerInlineDiagnostics(ends),
    registerTemplateSnippets(resolveTemplate),
    window.onDidChangeActiveTextEditor(activeDraftChanged),
    window.onDidChangeTextEditorSelection(({ textEditor }) => {
      if (textEditor !== window.activeTextEditor) return;
      linked.updateTopics();
      contextKeys.updateTemplate();
    }),
    registerViewRename(projects, files, current),
    registerDashboardEditing(resolveSource, registerDashboardReview(context)),
    registerDefinitions(context, api, files, current, dataFor),
    registerDraftLinks(files, current, api),
    definitions.provider,
    registerAudit(current, () => data, search),
    registerBlueprintAuthoring(resolveSource, renderInputTarget),
    registerBlueprintEditing(resolveSource),
    navigation,
    registerActionCompletion(lookup, resolveSource, navigation),
    registerRequiredInputs(resolveSource),
    own,
    why,
    tryNow,
    usedBy,
    macroTries,
    ...registerWritingHelp({
      own,
      lines,
      recognized,
      resolveSource,
      resolveTemplate,
      lookup,
      openNew: files.openNew,
    }),
    names.disposable,
    registerDocumentation(),
    registerMenuNames(),
    commands.registerCommand(
      "spook.inspectHoverAttributes",
      async (handle: unknown) => {
        const remote = current();
        const id = attributeTarget(handle, data);
        if (!remote || !id) return;
        const active = () => current() === remote;
        try {
          await inspectAttributes(remote, id, active);
        } catch {
          if (active())
            void window.showWarningMessage(
              t("Could not inspect attributes for {0}.", id),
            );
        }
      },
    ),
    {
      dispose: () => {
        stopWatching?.();
        data?.platforms.dispose();
        data = editorData = undefined;
      },
    },
    openCommand("localDrafts", recovery.pick),
    command("revertLocal", recovery.revertLocal),
    openCommand("openDocument", choose),
    openCommand("openAutomation", () => choose("automation")),
    openCommand("openScript", () => choose("script")),
    openCommand("openScene", () => choose("scene")),
    openCommand("openDashboard", () => choose("dashboard")),
    command("findUses", async (_doc, draft) => {
      if (!connected || connected.home !== draft.home)
        throw new Error(t("Connect to the home that owns this draft first."));
      await search.findUses(connected, draft.ref);
    }),
    writeCommand("renameDocument", async (doc, draft) => {
      await rename(doc, draft);
      refreshExplorer();
    }),
    writeCommand("deleteDocument", async (doc, draft) => {
      await remove(doc, draft);
      refreshExplorer();
    }),
    command("inspect", inspection.start),
    openInHomeAssistant(saved),
    registerRunNow({
      ...saved,
      inFile: underCursor(projects, linked, current),
      current,
      homeData: () => data,
      away: () => away,
      nameOf: (id) => entities.nameOf(id),
      open: recordings.open,
    }),
    ...registerDashboardViews(command, {
      api,
      current,
      lookup,
      projects,
      linked,
    }),
    command("duplicateDocument", duplicate),
    command("compareDocument", compare),
    command("seeChange", sync.seeChange),
    command("resolveChanges", merge.resolve),
    command("validateDraft", validation.manual, fileValidation.manual),
    writeCommand("saveDocument", async (doc, draft, named) => {
      await save(doc, draft);
      if (named) void offline.offer(draft);
    }),
    command("reloadDocument", reload),
    writeCommand("restorePrevious", restorePrevious),
  );

  // What follows the home is told in one of the four functions below. Something
  // new that keeps anything about a home belongs in each one that fits.

  // Integrations add what they have one by one while a home starts. What was
  // read before the end of that is likely incomplete.
  function homeStarted(remote: Remote) {
    data?.invalidateTargets();
    data?.invalidateActions();
    data?.dashboard.invalidate();
    refreshExplorer();
    actions.refresh();
    diagnostics.update(remote);
    entities.registryChanged();
    validation.refreshScriptNotes();
    yaml.refreshActions();
    targets.update();
    names.refresh();
    usedBy.homeChanged();
    unanswered.changeHome(remote);
    helpers.changeHome(remote);
    drafts.refresh();
    live.homeStarted();
  }

  // Somebody signed out or chose another home. Nothing of this one may stay.
  function leaveHome(home?: string) {
    visit++;
    clearMissing();
    revisions.clear(home);
    clearTemplates();
    macroTries.clear();
    madeBlueprint.refresh();
    scratchpad.goodbye();
    summary.clear();
    impact.clear();
    clearBlueprintPreview();
    sceneRoom.clear();
    helpers.clear();
    unanswered.clear();
  }

  // Something changed in the home, while it is connected.
  function homeChanged(type: string, event: unknown) {
    if (type === "service_registered" || type === "service_removed") {
      yaml.refreshActions();
      actions.refresh();
      operations.servicesChanged();
    }
    if (type.endsWith("_registry_updated")) entities.registryChanged();
    if (type === "entity_registry_updated") yaml.refreshVisible();
    if (
      type.startsWith("service_") ||
      type === "automation_reloaded" ||
      type === "lovelace_updated" ||
      type === "entity_registry_updated"
    )
      usedBy.homeChanged();
    targets.update(type, event);
    if (type === "repairs_issue_registry_updated") ignores.changed(event);
    if (type.endsWith("_registry_updated")) names.refresh();
    drafts.incoming(type, event);
    sync.refresh(type, event);
  }

  // A home connected, dropped out, or was left.
  function updateLiveHome(remote?: Remote, lost?: Away) {
    tellSidebar(lost);
    // Only the retry moved on. Everything on screen stepped back already.
    if (lost && lost.home === away?.home) {
      away = lost;
      return;
    }
    if (remote && remote === connected) return homeStarted(remote);

    const previous = (connected ?? away)?.home;
    const next = (remote ?? lost)?.home;
    away = lost;
    if (previous !== next) leaveHome(previous);

    clearPreviews();
    stopWatching?.();
    data?.platforms.dispose();
    inspection.stop();
    connected = remote;

    refreshDebugger();
    refreshTimeline();
    drafts.refresh();
    oldDraft.refresh();
    operations.changeHome(remote, lost);

    data =
      remote &&
      homeData(remote.client, remote.client.result.capabilities, env.language);
    editorData =
      data && remote
        ? draftCatalog(data, remote.home, () => workspace.textDocuments, lookup)
        : undefined;

    differences.changeHome(previous === next);
    refreshExplorer();
    actions.connect(remote, data, lost);
    // The icons are the same with or without a connection.
    if (!lost) void icons.connect(remote, data);
    updateHandoff?.(remote);
    configurationFolders.update(remote, lost);
    diagnostics.update(remote, lost);
    entities.connect(remote, data, lost);

    // A home that dropped out keeps its panels. Signing out or choosing another
    // home clears them at once.
    updateSimulation(next);
    why.changeHome(remote, next);
    tryNow.changeHome(remote, next);
    scratchpad.changeHome();
    updateDashboardPreview(next);

    linked.changeHome(data);
    usedBy.changeHome(remote, next);
    recheckFiles?.();
    competing.refresh();
    refreshOutline(lost);
    sync.changeHome(remote);
    void revisions.recall(window.activeTextEditor?.document);
    landing.refresh();
    automationSwitch.refresh();
    validation.refresh();
    fileValidation.reset();
    ignores.changeHome(remote, next);
    hints.changeHome(remote, next);
    if (lost) targets.hold();
    else targets.update();
    if (previous === next) names.refresh();
    else names.forget();

    stopWatching =
      remote &&
      data &&
      watchHome(remote.client, data, (type, event) => {
        if (connected === remote) homeChanged(type, event);
      });

    live.changeHome(remote, !!lost);
    practice.homeChanged();
    yaml.changeHome(remote);
    unanswered.changeHome(remote);
    helpers.changeHome(remote);
  }

  return {
    updateLiveHome,
    depart,
    keepBoth: files.keepBoth,
    assistanceContext() {
      const doc = window.activeTextEditor?.document;
      const draft = doc && lookup(doc.uri);
      const folder =
        doc &&
        linked.activeConfiguration() &&
        workspace.getWorkspaceFolder(doc.uri);
      const home = current();
      const ownerConnected =
        !!home &&
        (draft
          ? draft.home === home.home
          : folder
            ? linked.linked(folder)
            : doc?.uri.scheme === "spook-trace" &&
              recordings.snapshot(doc.uri)?.home === home.home);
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
    async hasDrafts(home?: string) {
      return configurationFolders.unsaved(home) || files.hasDrafts(home);
    },
  };
}
