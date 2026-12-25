import {
  type ExtensionContext,
  type FileChangeEvent,
  Hover,
  languages,
  Location,
  Position,
  Range,
  type TextDocument,
  type Uri,
  workspace,
  type WorkspaceFolder,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { registerDashboardLinks } from "../dashboards/route-references.ts";
import type { HomeData } from "../home/home-data.ts";
import { registerConfigurationReferences } from "../navigation/configuration-references.ts";
import { registerPathCommands } from "../navigation/path-commands.ts";
import { scriptLookup } from "../navigation/script-lookup.ts";
import { registerScriptNavigation } from "../navigation/script-navigation.ts";
import { registerConfigurationSymbols } from "../navigation/workspace-symbols.ts";
import { registerTemplateImports } from "../templates/import-navigation.ts";
import { calmProblems } from "../validation/calm/calm-problems.ts";
import { rangeOf } from "../yaml/ranges.ts";
import { syntaxProblems } from "../yaml/syntax-problems.ts";
import { registerConfigurationFolder } from "./add-folder.ts";
import { migrationsAt } from "./authoring/migration-check.ts";
import {
  migrationDiagnostic,
  migrationNotes,
} from "./authoring/migration-notes.ts";
import {
  blueprintDiagnostics,
  type BlueprintHome,
  registerBlueprints,
} from "./blueprints/editor.ts";
import {
  anchorChecks,
  contentChecks,
  includeChecks,
  syntaxChecks,
} from "./file-checks.ts";
import { fileProviders } from "./file-providers.ts";
import { includeCard } from "./includes/card.ts";
import { registerIncludeCheck } from "./includes/report.ts";
import { registerGoToIncludingFile } from "./parents/go-to.ts";
import {
  registerIncludeReferences,
  registerIncludingFiles,
} from "./parents/references.ts";
import { scriptFieldDefinition } from "./script-field.ts";
import {
  registerSecretCommands,
  secretDiagnostics,
  secretHover,
} from "./secret-editor.ts";
import { tagCompletion } from "./tag-completion.ts";
import {
  configurationBuffers,
  configurationWatchers,
  remoteConfigurationChanges,
} from "./watchers.ts";
import { configurationProjects, folderOf, projectUri } from "./workspace.ts";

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
  const live = options.live ?? (async () => undefined);
  const providers = fileProviders(projects, live, options.current);
  let connection = 0;
  const problems = syntaxProblems(languages, calmProblems("spook.includes"));
  const selector = { pattern: "**/*.{yaml,yml}" };
  const buffers = configurationBuffers((uri) => changed(uri, true));
  const watchers = configurationWatchers(
    selector.pattern,
    changed,
    options.onConfigurationCreated,
    (folder) => {
      projects.invalidate(folder);
      refreshFolder(folder);
    },
    projects.included,
  );
  let timer: ReturnType<typeof setTimeout> | undefined;

  // The release notes behind a problem, for the hover on it.
  let notes = new WeakMap<
    TextDocument,
    { version: number; revision: number; hovers: Hover[] }
  >();
  const watches = new Map<TextDocument, { data: HomeData; stop: () => void }>();
  const revisions = new WeakMap<TextDocument, number>();
  function release(doc: TextDocument) {
    watches.get(doc)?.stop();
    watches.delete(doc);
  }
  function releaseAll() {
    connection++;
    notes = new WeakMap();
    for (const doc of watches.keys()) release(doc);
  }

  async function check(doc: TextDocument) {
    const revision = (revisions.get(doc) ?? 0) + 1;
    revisions.set(doc, revision);
    let watching = false;
    const epoch = connection;
    const version = doc.version;
    const source = await projects.get(doc);
    const current = () =>
      !doc.isClosed &&
      doc.version === version &&
      epoch === connection &&
      revisions.get(doc) === revision;
    if (!current()) return;
    providers.update(doc, source);
    if (!source) {
      problems.delete(doc.uri);
      return release(doc);
    }
    const hovers: Hover[] = [];
    const diagnostics = includeChecks(doc, source);
    const mistakes = syntaxChecks(doc, source);
    diagnostics.push(...mistakes);
    // A file that cannot be read says nothing about what is in it.
    if (!mistakes.length) {
      diagnostics.push(...anchorChecks(doc));

      const migrations = await migrationsAt(doc, source, live, (data) => {
        if (!current()) return;
        watching = true;
        if (watches.get(doc)?.data === data) return;
        release(doc);
        const stop = data.observeImports(() => void check(doc));
        watches.set(doc, { data, stop });
      });
      if (!current() || !migrations.every((match) => match.current())) return;
      for (const match of migrations) {
        const item = migrationDiagnostic(doc, match);
        diagnostics.push(item);
        hovers.push(new Hover(migrationNotes(match), item.range));
      }

      diagnostics.push(...contentChecks(doc, source));
    }

    diagnostics.push(...(await secretDiagnostics(doc, source)));
    if (source.current())
      diagnostics.push(...(await blueprintDiagnostics(doc, source)));
    if (!source.current() || !current()) return;
    if (!watching) release(doc);
    for (const item of diagnostics) item.source = "Spook";
    if (hovers.length) notes.set(doc, { version, revision, hovers });
    else notes.delete(doc);
    problems.set(doc.uri, diagnostics);
  }

  function refresh() {
    options.onChange?.();
    clearTimeout(timer);
    timer = setTimeout(() => {
      options.onRefresh?.();
      for (const doc of workspace.textDocuments)
        if (folderOf(doc.uri)) void check(doc);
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
    for (const doc of workspace.textDocuments)
      if (folderOf(doc.uri) === folder) notes.delete(doc);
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
    problems,
    watchers,
    { dispose: () => clearTimeout(timer) },
    { dispose: releaseAll },
    workspace.onDidChangeWorkspaceFolders(() => {
      releaseAll();
      watchers.refresh();
      providers.dispose();
      projects.invalidate();
      problems.clear();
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
      if (doc.isDirty) buffers.edit(doc);
      else if (folderOf(doc.uri)) refresh();
      if (folderOf(doc.uri)) void providers.open(doc);
    }),
    workspace.onDidCloseTextDocument((doc) => {
      release(doc);
      providers.remove(doc);
      problems.delete(doc.uri);
      buffers.close(doc);
    }),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (contentChanges.length) buffers.edit(document);
    }),
    languages.registerDefinitionProvider(selector, {
      async provideDefinition(doc, position, token) {
        const source = await projects.get(doc);
        const link = source?.links.find((ref) =>
          rangeOf(doc, ref).contains(position),
        );
        if (source && link)
          return link.targets.map(
            (path) =>
              new Location(projectUri(source.folder, path), new Position(0, 0)),
          );
        if (!source || token.isCancellationRequested) return;
        const version = doc.version;
        const lookup = scriptLookup(
          async () => (await options.live?.(doc))?.data,
          () =>
            !token.isCancellationRequested &&
            !doc.isClosed &&
            version === doc.version &&
            source.current(),
        );
        const field = await scriptFieldDefinition(
          source.data,
          source.path,
          doc.getText(),
          doc.offsetAt(position),
          lookup.read,
        );
        if (!field || !(await lookup.valid())) return;
        return new Location(
          projectUri(source.folder, field.path),
          new Range(
            field.start.line - 1,
            field.start.col - 1,
            field.end.line - 1,
            field.end.col - 1,
          ),
        );
      },
    }),
    languages.registerHoverProvider(selector, {
      async provideHover(doc, position) {
        const source = await projects.get(doc);
        const entry = notes.get(doc);
        if (
          source?.current() &&
          entry?.version === doc.version &&
          entry.revision === revisions.get(doc)
        ) {
          const note = entry.hovers.find((hover) =>
            hover.range?.contains(position),
          );
          if (note) return note;
        }
        const link = source?.links.find((ref) =>
          rangeOf(doc, ref).contains(position),
        );
        if (source && link)
          return new Hover(includeCard(link, source.data), rangeOf(doc, link));
        const secret = source?.secretRefs.find((ref) =>
          rangeOf(doc, ref).contains(position),
        );
        if (source && secret) return secretHover(doc, source, secret);
      },
    }),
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
      releaseAll();
      for (const doc of workspace.textDocuments)
        if (folderOf(doc.uri)) void check(doc);
    },
    onFilesChanged(changes: readonly FileChangeEvent[]) {
      const folder = remoteConfigurationChanges(projects, changes);
      if (folder) refreshFolder(folder);
    },
  };
}
