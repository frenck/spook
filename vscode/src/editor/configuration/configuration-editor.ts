import {
  type ExtensionContext,
  type FileChangeEvent,
  languages,
  type Uri,
  workspace,
  type WorkspaceFolder,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { registerDashboardLinks } from "../dashboards/route-references.ts";
import { registerConfigurationReferences } from "../navigation/configuration-references.ts";
import { registerPathCommands } from "../navigation/path-commands.ts";
import { registerScriptNavigation } from "../navigation/script-navigation.ts";
import { registerConfigurationSymbols } from "../navigation/workspace-symbols.ts";
import { registerTemplateImports } from "../templates/import-navigation.ts";
import { registerConfigurationFolder } from "./add-folder.ts";
import { type BlueprintHome, registerBlueprints } from "./blueprints/editor.ts";
import { fileDefinitions, fileHovers } from "./file-navigation.ts";
import { fileProviders } from "./file-providers.ts";
import { registerIncludeCheck } from "./includes/report.ts";
import { OpenFileChecks } from "./open-file-checks.ts";
import { registerGoToIncludingFile } from "./parents/go-to.ts";
import {
  registerIncludeReferences,
  registerIncludingFiles,
} from "./parents/references.ts";
import { registerSecretCommands } from "./secret-editor.ts";
import { tagCompletion } from "./tag-completion.ts";
import {
  configurationWatchers,
  remoteConfigurationChanges,
} from "./watchers.ts";
import { configurationProjects, folderOf } from "./workspace.ts";

export function registerConfiguration(
  context: ExtensionContext,
  projects = configurationProjects(),
  options: {
    onChange?: () => void;
    onRefresh?: () => void;
    onConfigurationCreated?: (folder: WorkspaceFolder) => void;
    live?: BlueprintHome;
    current?: () => Remote | undefined;
  } = {},
) {
  const live = options.live ?? (() => Promise.resolve(undefined));
  const providers = fileProviders(projects, live, options.current);
  const checks = new OpenFileChecks(projects, providers, live);
  const selector = { pattern: "**/*.{yaml,yml}" };
  const watchers = configurationWatchers({
    pattern: selector.pattern,
    changed,
    created: options.onConfigurationCreated,
    foldersChanged(folder) {
      projects.invalidate(folder);
      refreshFolder(folder);
    },
    isIncluded: projects.included,
  });
  let timer: ReturnType<typeof setTimeout> | undefined;

  function refresh() {
    options.onChange?.();
    clearTimeout(timer);
    timer = setTimeout(() => {
      options.onRefresh?.();
      checks.checkAll();
    }, 350);
  }

  function start() {
    for (const doc of workspace.textDocuments)
      if (folderOf(doc.uri)) void providers.open(doc);
    refresh();
  }

  function changed(uri: Uri, sameFiles = false) {
    const folder = folderOf(uri);
    if (!folder) return;
    if (sameFiles) projects.edit(folder, uri);
    else projects.invalidate(folder);
    refreshFolder(folder);
  }

  function refreshFolder(folder: WorkspaceFolder) {
    checks.forgetNotes(folder);
    refresh();
  }

  registerSecretCommands(context, selector, projects);
  registerBlueprints(context, selector, projects, options.live);
  context.subscriptions.push(
    registerConfigurationFolder(),
    registerGoToIncludingFile(projects),
    projects,
    providers,
    registerPathCommands(projects),
    registerIncludingFiles(projects),
    registerDashboardLinks({ selector, source: projects.get }),
    registerIncludeCheck(projects),
    registerConfigurationSymbols(projects),
    // F12 and references can arrive before the first debounced file check.
    registerTemplateImports(projects),
    registerConfigurationReferences({ selector, source: projects.get }),
    registerIncludeReferences({ selector, source: projects.get }),
    registerScriptNavigation(
      { selector, source: projects.get },
      async (doc) => (await options.live?.(doc))?.data,
    ),
    checks,
    watchers,
    { dispose: () => clearTimeout(timer) },
    workspace.onDidChangeWorkspaceFolders(() => {
      checks.forgetHome();
      watchers.refresh();
      providers.dispose();
      projects.invalidate();
      checks.clear();
      start();
    }),
    workspace.onDidGrantWorkspaceTrust(() => {
      watchers.refresh();
      start();
    }),
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("spook.checks")) refresh();
    }),
    workspace.onDidOpenTextDocument((doc) => {
      if (doc.isDirty) changed(doc.uri, true);
      else if (folderOf(doc.uri)) refresh();
      if (folderOf(doc.uri)) void providers.open(doc);
    }),
    workspace.onDidCloseTextDocument((doc) => {
      checks.close(doc);
      providers.remove(doc);
      // Its text can differ from the file, also without an edit: the file changed
      // and VS Code did not show that yet.
      changed(doc.uri, true);
    }),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (contentChanges.length) changed(document.uri, true);
    }),
    fileDefinitions(selector, projects, options.live),
    fileHovers(selector, projects, checks),
    languages.registerCompletionItemProvider(
      selector,
      tagCompletion(projects),
      "!",
      "/",
      " ",
      "'",
      '"',
    ),
  );
  start();
  return {
    recheck() {
      checks.forgetHome();
      checks.checkAll();
    },
    onFilesChanged(changes: readonly FileChangeEvent[]) {
      const folder = remoteConfigurationChanges(projects, changes);
      if (folder) refreshFolder(folder);
    },
  };
}
