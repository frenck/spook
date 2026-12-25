import { registerCopilotActions } from "./copilot-actions.ts";
import { registerStepWrapping } from "./automations/wrap/editor.ts";
import { registerAutomationSimulation } from "./automation-simulation.ts";
import { registerProposalReview } from "./copilot-proposal.ts";
import { registerEditorTools } from "./copilot.ts";
import { t } from "../i18n.ts";
import { registerDashboardPreview } from "./dashboards/live-preview/live-preview.ts";
import { repairSelection } from "./diagnostics/repair-selection.ts";
import { previousRevisions } from "./drafts/previous.ts";
import { registerReview } from "../reviews/prompt.ts";
import { registerConfigHelperHint } from "./configuration/config-helper.ts";
import { draftCatalog } from "./scripts/draft-catalog.ts";
import { scriptAction } from "./scripts/identities.ts";
import { registerEntitySummary } from "./navigation/entities/summary.ts";
import { registerInspectionActions } from "./templates/inspection-actions.ts";
import { registerNavigationChecks } from "./dashboards/navigation-checks.ts";
import { registerViewRename } from "./dashboards/editing/rename-editor.ts";
import { draftRoutes } from "./dashboards/dashboard-navigation.ts";
import { registerDraftLinks } from "./dashboards/route-references.ts";
import { oldDraftNotice } from "./workspace/changes/old-draft.ts";
import { registerLocalDrafts } from "./workspace/changes/view.ts";
import {
  entityNavigation,
  type ResolveInput,
} from "./navigation/entities/navigation.ts";
import { registerTemplateSnippets } from "./templates/snippets/provider.ts";
import { registerInlineDiagnostics } from "./validation/inline/diagnostics.ts";
import { registerFolderEdits } from "./workspace/categories/edit.ts";
import {
  pickDashboardIcon,
  registerIconChange,
} from "./workspace/icons/change-icon.ts";
import { registerLabelChange } from "./workspace/labels/change-labels.ts";
import { registerReplacement } from "./targets/refactor/command.ts";
import { registerCategoryChange } from "./workspace/change-category.ts";
import { registerDashboardReview } from "./dashboards/editing/review.ts";
import { registerDashboardEditing } from "./dashboards/editing/editor.ts";
import type { Away } from "../connection/away.ts";
import type { ConnectionHost } from "../connection/controller.ts";
import { tellAway, tellSidebar } from "./away-notice.ts";
import { takingItsTime } from "./taking-its-time.ts";
import { registerConfigurationFolders } from "./configuration-folder/register.ts";
import { registerDashboardNavigation } from "./dashboards/navigation.ts";
import type { recentDocuments } from "./workspace/recent.ts";
import { registerActionBrowser } from "./actions/action-browser.ts";
import { registerRecentRuns } from "./runs/recent-runs.ts";
import { keepMoreRuns } from "./runs/keep-more-runs.ts";
import type { RunItem } from "./runs/run-list.ts";
import { registerIconExplorer } from "./icons/icon-explorer.ts";
import { folderOfHome } from "./operations/home-folder.ts";
import { registerOperations } from "./operations/operations.ts";
import { openReportedLocation } from "./configuration/reported-location.ts";
import { registerDiagnostics } from "./diagnostics/diagnostics.ts";
import { registerOutline } from "./outline/outline.ts";
import { revealEvidence } from "./explore/xray/reveal.ts";
import { registerEntities } from "./explore/entity-editor.ts";
import { inspectAttributes } from "./explore/inspection/inspector.ts";
import { attributeTarget } from "./hover/attribute-link.ts";
import { registerMenuNames } from "./menu-names.ts";
import { registerDocumentation } from "./hover/hover-markdown.ts";
import { registerNoteHover } from "./hover/note-hover.ts";
import {
  commands,
  env,
  UIKind,
  window,
  workspace,
  type ExtensionContext,
  type TextDocument,
} from "vscode";
import { followTour } from "../connection/tour.ts";
import type { SavedPlace } from "../connection/handoff.ts";
import { homeName } from "../connection/home-name.ts";
import type { Remote } from "../connection/session.ts";
import { registerRecipes } from "./automations/recipe-editor.ts";
import { configurationProjects, folderOf } from "./configuration/workspace.ts";
import { registerBlueprintLinks } from "./navigation/blueprint/links.ts";
import { registerCompetingEdits } from "./configuration/source/competing.ts";
import { registerLinkedEditor } from "./configuration/linked-editor.ts";
import type { ResolveSource } from "./completion/source.ts";
import { registerConfiguration } from "./configuration/configuration-editor.ts";
import { registerBlueprintPreview } from "./blueprints/preview/command.ts";
import { homeBlueprint } from "./blueprints/preview/source.ts";
import { registerBlueprintEditing } from "./blueprints/edit.ts";
import { registerOwnBlueprint } from "./blueprints/own/command.ts";
import { renderInputTarget } from "./blueprints/input-hover.ts";
import { sourceEntity } from "./explore/entity-at.ts";
import {
  managedInputTarget,
  registerBlueprintAuthoring,
} from "./blueprints/authoring.ts";
import { registerActionCompletion } from "./completion/action-completion.ts";
import { registerRequiredInputs } from "./completion/required-editor.ts";
import { showYamlDashboard } from "./dashboards/yaml-browser.ts";
import {
  showDashboard,
  showGeneratedDashboard,
} from "./dashboards/dashboard-browser.ts";
import { registerCreation } from "./drafts/create-editor.ts";
import { documentSync } from "./drafts/document-sync.ts";
import {
  entityReference,
  type DocumentKind,
  type DocumentRef,
  type Draft,
  type EditorAPI,
} from "./drafts/draft.ts";
import { documentManagement } from "./drafts/manage-editor.ts";
import { saveLanding, type Landed } from "./drafts/landing.ts";
import { lostSaves } from "./drafts/lost-save.ts";
import { registerMerge } from "./drafts/merge-editor.ts";
import { offlineSaves } from "./drafts/offline.ts";
import { draftDeparture } from "./drafts/departure.ts";
import { draftRecovery } from "./drafts/recovery-editor.ts";
import { deletedItems } from "./drafts/deleted.ts";
import { earlierVersions } from "./drafts/history/earlier-versions.ts";
import type { VersionKeeper } from "./drafts/history/keeper.ts";
import { puttingBack } from "./drafts/history/put-back.ts";
import { draftEdits } from "./drafts/save-editor.ts";
import { homeData, watchHome, type HomeData } from "./home/home-data.ts";
import { registerHelperCreation } from "./helpers/create.ts";
import { registerHelperHints } from "./helpers/hints.ts";
import { registerInspection } from "./inspection/inspect-editor.ts";
import { registerLiveEditor } from "./live/live-editor.ts";
import { lineEnds } from "./live/line-ends.ts";
import { registerDefinitions } from "./navigation/definitions.ts";
import { showSaved } from "./navigation/saved-place.ts";
import { registerEntityInvestigation } from "./runs/entity-investigation.ts";
import { registerRunTimeline } from "./runs/timeline.ts";
import { registerHistory } from "./runs/run-history.ts";
import { practiceHome, practiceRemote } from "./practice/hallway.ts";
import { practiceUri, registerPractice } from "./practice/practice.ts";
import type { RunSource } from "./runs/trace-viewer.ts";
import { underCursor } from "./run-now/in-file.ts";
import { registerRunNow } from "./run-now/register.ts";
import { impactLocations } from "./search/impact-locations.ts";
import { managedCounterpart } from "./runs/debug/counterpart.ts";
import { registerDebugger } from "./runs/debug/editor.ts";
import { registerSearch } from "./search/search-editor.ts";
import { registerAudit } from "./targets/audit-editor.ts";
import { registerTriggerBranches } from "./automations/branches/editor.ts";
import { registerStepReshaping } from "./automations/reshape/editor.ts";
import { registerRowEditing } from "./automations/rows/editor.ts";
import { registerCardFirst } from "./dashboards/card-first/provider.ts";
import { registerCardWrapping } from "./dashboards/editing/wrap-editor.ts";
import { registerSceneRoom } from "./scenes/register.ts";
import { registerScriptInputs } from "./scripts/inputs/editor.ts";
import { closesBlocks } from "./templates/writing/closing-typing.ts";
import { registerNormalConditions } from "./templates/writing/condition-action.ts";
import { registerNamedTemplates } from "./templates/writing/named-completion.ts";
import { registerTargetNames } from "./targets/names/provider.ts";
import { registerMissingReplacement } from "./targets/missing/editor.ts";
import { registerIgnore } from "./targets/ignore/ignore-editor.ts";
import { fileItems } from "./targets/ignore/items.ts";
import { registerTargetProblems } from "./targets/target-problems.ts";
import { registerEntityFirst } from "./target-insertion/entity-first/provider.ts";
import { registerTargetInsertion } from "./target-insertion/target-editor.ts";
import { registerTemplateInspection } from "./templates/inspect.ts";
import { registerFileValidation } from "./validation/file-validation.ts";
import { registerValidation } from "./validation/validation-editor.ts";
import { registerAliasHover } from "./why/alias-hover.ts";
import { showLine } from "./why/line.ts";
import {
  registerTryMacro,
  tryMacroCommand,
  tryMacroTitle,
} from "./templates/macros/try-editor.ts";
import { userOpener } from "./used-by/open-user.ts";
import { registerUsedBy } from "./used-by/register.ts";
import { registerTryHover } from "./dry-run/alias-hover.ts";
import { registerTry } from "./dry-run/command.ts";
import { registerSummary } from "./summary/above.ts";
import { registerWhy } from "./why/register.ts";
import type { Place } from "./why/story.ts";
import { documentOwnership } from "./workspace/ownership.ts";
import {
  documentCommands,
  openCommand,
} from "./workspace/document-commands.ts";
import { registerFiles } from "./workspace/draft-files.ts";
import {
  openInHomeAssistant,
  savedItems,
} from "./workspace/open-in-home-assistant.ts";
import { registerAutomationSwitch } from "./workspace/switch-automation.ts";
import { registerExplorer } from "./workspace/home-explorer.ts";
import { finishesLines } from "./yaml/line-end/typing.ts";
import { registerAfterEnter } from "./yaml/typing/after-enter.ts";
import { ownChanges } from "./yaml/typing/own-changes.ts";
import { registerDashes, startsLines } from "./yaml/new-line/enter-typing.ts";
import { registerAnchorEditing } from "./yaml/anchors/editor.ts";
import { isScratch } from "./scratchpad/address.ts";
import { registerScratchpad } from "./scratchpad/register.ts";
import { isJinjaFile } from "./templates/source.ts";
import { registerTemplateHelp } from "./templates/template-help.ts";
import { registerTemplateBlocks } from "./templates/writing/block-navigation.ts";
import { registerTemplateComments } from "./templates/writing/comment-command.ts";
import { registerNewLines } from "./yaml/new-line/typing.ts";
import { registerRewrites } from "./yaml/rewrite/editor.ts";
import { registerYamlPaste } from "./yaml/paste/provider.ts";
import { registerYamlEditor } from "./yaml/yaml-editor.ts";

declare const __SPOOK_MARKETPLACE__: boolean;

export function registerDocuments(
  context: ExtensionContext,
  home: EditorAPI,
  select: () => Promise<Remote | undefined>,
  startup: (() => Promise<unknown>) | undefined,
  connectLinked: (home: string) => Promise<Remote | undefined>,
  recent: ReturnType<typeof recentDocuments>,
  keeper: VersionKeeper,
  handoff?: ConnectionHost["registerHandoff"],
  welcomeVisible?: (visible: boolean, source?: string) => void,
  inStudio = false,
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
  const updateTree = registerExplorer(
    context,
    lookup,
    (remote, ref, preview) =>
      openReference(remote, ref, undefined, undefined, { preview }),
    recent,
    moveFile,
    (remote, id) => entities.addWatch(remote, id),
    (remote, id) => showGeneratedDashboard(remote, id, current),
    (remote, id) => entities.inspectReference(remote, id),
    async (remote, ref, file, preview) => {
      await openSelection({ home: remote.home, ref, file }, undefined, preview);
    },
  );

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
          openReference(
            remote,
            match.ref,
            match.key,
            () => selected() && valid(),
          ),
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
  const sync = documentSync(
    context,
    api,
    lookup,
    changed,
    inspection.changed,
    (doc, draft, before) => seeChange(doc, draft, before),
    () => {
      drafts.refresh();
      oldDraft.refresh();
      refreshNavigation();
    },
    files.retirePrevious,
    (draft) => unanswered.unconfirmed(draft),
    (doc, draft) => persist(doc.uri, draft),
    (draft, issue, justNow) => revisions.gone(draft, issue, justNow),
  );
  const merge = registerMerge(
    context,
    api,
    current,
    lookup,
    comparison,
    persist,
    inspection.changed,
    {
      confirm: (draft, text) => confirmLosses(draft, text),
      save: (doc, draft, text) =>
        writing(draft.home, () => save(doc, draft, text, text)),
    },
  );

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
      () => openReference(remote, { kind: domain, id }, key, undefined, false),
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
      updateTemplateTopic();
      await fileValidation.refresh();
    },
    onConfigurationCreated: linked.configurationCreated,
    live: linked.resolve,
    current,
  });

  recheckFiles = configurationEditor.recheck;

  async function open(kind?: DocumentKind) {
    const selection = await api.choose(kind);
    if (!selection) return;
    return openSelection(selection);
  }

  async function openSelection(
    selection: NonNullable<Awaited<ReturnType<EditorAPI["choose"]>>>,
    valid: () => boolean = () => true,
    preview = false,
  ) {
    const { home, ref } = selection;
    const remote = connected;
    if (remote?.home !== home) return;
    if (selection.generated && ref.kind === "dashboard")
      return showGeneratedDashboard(remote, ref.id, current);
    if (!selection.file) {
      await openReference(remote, ref, undefined, valid, { preview });
      return;
    }
    const location = await linked.source(remote, ref, selection.file.key);
    if (current() !== remote || !valid()) return;
    if (location) {
      await window.showTextDocument(location.uri, {
        selection: location.range,
        preview,
      });
      void recent.record(home, ref);
      return;
    }
    const link = t("Link Configuration…");
    const action = await window.showInformationMessage(
      t(
        "Home Assistant loads {0} from YAML. Spook couldn't identify a unique source in the configuration folders linked to {1}.",
        ref.id,
        homeName(remote),
      ),
      ...(workspace.isTrusted && workspace.workspaceFolders?.length
        ? [link]
        : []),
    );
    if (action && current() === remote && valid())
      await commands.executeCommand("spook.linkConfiguration");
  }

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
    const doc = await openReference(remote, ref, key, undefined, false);
    if (doc) await showSaved(doc, place);
  }

  async function openReference(
    remote: Remote,
    ref: DocumentRef,
    expectedKey?: string,
    valid: () => boolean = () => true,
    reveal: false | { preview: boolean } = { preview: false },
  ) {
    if (!remote || connected !== remote || !valid()) return;
    const item = await takingItsTime(api.open(remote.home, ref));
    if (connected !== remote || !valid()) return;
    if (expectedKey !== undefined && item.key !== expectedKey)
      throw new Error(t("The saved item changed."));
    const uri = await attach(remote.home, ref, item);
    if (connected !== remote || !valid()) return;
    const doc = await files.openRegistered(uri);
    if (connected !== remote || !valid()) return;
    if (reveal) await window.showTextDocument(doc, reveal);
    return doc;
  }

  async function reopenDraft({ home, domain, id, key, source }: RunSource) {
    const remote = connected;
    if (!remote || remote.home !== home)
      throw new Error(
        t("Connect to the home that owns this {0} first.", t(domain)),
      );
    const ref = { kind: domain, id };
    const item = await api.open(home, ref);
    if (remote !== connected || item.key !== key)
      throw new Error(
        t(
          "The original {0} is no longer available on this connection.",
          t(domain),
        ),
      );
    const uri = await attach(home, ref, item);
    if (remote !== connected || uri.toString() !== source.toString())
      throw new Error(t("Could not identify the original draft."));
    const doc = await files.openRegistered(uri);
    if (remote !== connected)
      throw new Error(t("The connection changed while opening the draft."));
    return doc;
  }

  function dashboard(destination: "beside" | "external" | "copy") {
    return (doc: TextDocument, draft: Draft) => {
      const remote = connected;
      return showDashboard(
        doc,
        draft,
        connected?.home === draft.home ? api : undefined,
        destination,
        () => connected === remote && lookup(doc.uri) === draft,
      );
    };
  }

  function yamlDashboard(destination: "beside" | "external" | "copy") {
    return () => showYamlDashboard(destination, projects, linked, current);
  }

  const { command, onDraft } = documentCommands(
    files,
    current,
    (remote, ref, renameTarget) =>
      openReference(
        remote,
        ref,
        renameTarget?.savedKey,
        undefined,
        renameTarget ? false : undefined,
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
        openReference(remote, ref, key, undefined, false),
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
  const { save, compare, reload, restorePrevious, seeChange, confirmLosses } =
    draftEdits({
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
  // The way the Home view opens it. Gives the draft, or nothing when it went to
  // YAML in a file.
  async function openWritten(remote: Remote, { id, key }: Place) {
    const ref = entityReference(id);
    const owner = (await documentOwnership(remote)).get(id);
    if (current() !== remote) return;
    if (owner?.source !== "file") return openReference(remote, ref);
    const file = { key: ref.kind === "script" ? owner.scriptKey : key };
    await openSelection({ home: remote.home, ref, file });
  }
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
    open: openReference,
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
        openReference(remote, ref, key, undefined, false),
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
  let inlineTemplate = false;
  function updateTemplateTopic() {
    const editor = window.activeTextEditor;
    const doc = editor?.document;
    const next =
      !!editor &&
      !!doc &&
      workspace.isTrusted &&
      (doc.uri.scheme === "spook" || linked.activeConfiguration()) &&
      /\{[{%#]/.test(doc.lineAt(editor.selection.active.line).text);
    if (next === inlineTemplate) return;
    inlineTemplate = next;
    void commands.executeCommand("setContext", "spook.inlineTemplate", next);
  }
  function activeDraftChanged() {
    updateTemplateTopic();
    const doc = window.activeTextEditor?.document;
    const draft = doc && lookup(doc.uri);
    void revisions.recall(doc);
    ownBlueprint.tell();
    void commands.executeCommand(
      "setContext",
      "spook.draftKind",
      draft?.kind ?? "",
    );
    void commands.executeCommand(
      "setContext",
      "spook.newDraft",
      !!draft?.isNew,
    );
    void commands.executeCommand(
      "setContext",
      "spook.newDebugDraft",
      !!draft?.isNew &&
        (draft.kind === "script" || draft.kind === "automation"),
    );
    // Breakpoint contributions use the global context, outside the editor.
    void commands.executeCommand(
      "setContext",
      "spook.debugDocument",
      doc?.uri.scheme === "spook" &&
        !!draft &&
        !draft.isNew &&
        draft.kind !== "dashboard" &&
        draft.kind !== "scene",
    );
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
      updateTemplateTopic();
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
    registerNewLines(recognized, own),
    lines,
    registerAfterEnter(own, [
      startsLines(recognized, own),
      lines.help,
      closesBlocks(resolveTemplate, own),
    ]),
    registerDashes(recognized, own),
    registerRewrites(recognized),
    registerAnchorEditing(recognized),
    registerEntityFirst(resolveSource),
    registerCardFirst(resolveSource),
    registerTemplateHelp(resolveTemplate),
    registerNamedTemplates(resolveTemplate),
    registerTemplateBlocks(resolveTemplate),
    registerTemplateComments(recognized),
    registerYamlPaste(resolveSource, own),
    registerStepWrapping(resolveSource, lookup, files.openNew),
    registerRowEditing(resolveSource),
    registerTriggerBranches(resolveSource),
    registerStepReshaping(resolveSource),
    registerCardWrapping(resolveSource),
    registerScriptInputs(resolveSource),
    registerNormalConditions(resolveSource),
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
    openCommand("openDocument", open),
    openCommand("openAutomation", () => open("automation")),
    openCommand("openScript", () => open("script")),
    openCommand("openScene", () => open("scene")),
    openCommand("openDashboard", () => open("dashboard")),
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
    command("viewDashboard", dashboard("beside"), yamlDashboard("beside")),
    command(
      "openDashboardExternal",
      dashboard("external"),
      yamlDashboard("external"),
    ),
    command("copyDashboardLink", dashboard("copy"), yamlDashboard("copy")),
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
    if (previous !== next) {
      visit++;
      clearMissing();
      revisions.clear(previous);
      clearTemplates();
      macroTries.clear();
      scratchpad.goodbye();
      summary.clear();
      impact.clear();
      clearBlueprintPreview();
      sceneRoom.clear();
      helpers.clear();
      unanswered.clear();
    }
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
        if (connected !== remote) return;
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
          ...(inlineTemplate ? ["template"] : []),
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
