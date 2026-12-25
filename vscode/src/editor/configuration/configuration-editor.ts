import { t } from "../../i18n.ts";
import type { Remote } from "../../connection/session.ts";
import { referral } from "../../referral.ts";
import { documentationUrl } from "../home/documentation.ts";
import type { HomeData } from "../home/home-data.ts";
import { migrationsAt } from "./authoring/migration-check.ts";
import { integrationProblems } from "./authoring/integration-problems.ts";
import { registerScriptNavigation } from "../navigation/script-navigation.ts";
import { registerTemplateImports } from "../templates/import-navigation.ts";
import { scriptLookup } from "../navigation/script-lookup.ts";
import { registerConfigurationFolder } from "./add-folder.ts";
import { registerDashboardLinks } from "../dashboards/route-references.ts";
import { fileMistakes } from "./file-mistakes.ts";
import { flowContext } from "./package-scope.ts";
import { aliasAnalysis } from "../yaml/anchors/aliases.ts";
import { documentAnchors } from "../yaml/anchors/index.ts";
import { hasYamlExtension } from "../yaml/anchors/navigation.ts";
import { originalMessages, syntaxProblems } from "../yaml/syntax-problems.ts";
import { calmProblems, evidence } from "../validation/calm/calm-problems.ts";
import {
  includeDiagnostics,
  includeSummary,
  registerIncludeCheck,
} from "./includes/report.ts";
import { tagPosition } from "./authoring/tag-position.ts";
import { tagChoices } from "./authoring/configuration-tag.ts";
import { blueprintDomain } from "./paths.ts";
import { authoring } from "./authoring/analysis.ts";
import { configurationTemplateProblems } from "./authoring/template-problems.ts";
import {
  CompletionItem,
  CompletionItemKind,
  Diagnostic,
  DiagnosticSeverity,
  DiagnosticTag,
  Hover,
  languages,
  Location,
  MarkdownString,
  Position,
  SnippetString,
  Range,
  workspace,
  type ExtensionContext,
  type FileChangeEvent,
  type WorkspaceFolder,
  type TextDocument,
  Uri,
} from "vscode";
import {
  registerSecretCommands,
  secretDiagnostics,
  secretHover,
  secretSuggestions,
} from "./secret-editor.ts";
import { includeChoices } from "./includes/completion.ts";
import { readTags } from "./tags.ts";
import { configurationProjects, folderOf, projectUri } from "./workspace.ts";
import {
  blueprintDiagnostics,
  registerBlueprints,
  type BlueprintHome,
} from "./blueprints/editor.ts";
import { registerConfigurationSymbols } from "../navigation/workspace-symbols.ts";
import {
  configurationBuffers,
  configurationWatchers,
  remoteConfigurationChanges,
} from "./watchers.ts";
import { fileProviders } from "./file-providers.ts";
import { registerGoToIncludingFile } from "./parents/go-to.ts";
import {
  registerIncludeReferences,
  registerIncludingFiles,
} from "./parents/references.ts";
import { registerConfigurationReferences } from "../navigation/configuration-references.ts";
import { registerPathCommands } from "../navigation/path-commands.ts";
import { configurationTriggerIssues } from "../automations/trigger-tools.ts";
import { configurationSyntaxIssues } from "../validation/configuration-syntax.ts";
import { sectionProblems } from "./section-problems.ts";
import { quoteProblems, quotesCode } from "./quotes/problems.ts";
import { configurationYaml } from "./sections.ts";
import { scriptFieldDefinition } from "./script-field.ts";
import { configuration, type Link } from "./project.ts";
import { firstOf } from "../first-of.ts";

function range(doc: TextDocument, ref: { start: number; end: number }) {
  return new Range(doc.positionAt(ref.start), doc.positionAt(ref.end));
}

function describe(tag: string) {
  switch (tag) {
    case "!include":
      return t("Load one YAML file.");
    case "!include_dir_named":
      return t("Use each YAML filename as a key in a mapping.");
    case "!include_dir_merge_named":
      return t("Merge the mappings in these files.");
    case "!include_dir_list":
      return t("Load each nonempty file as one list item.");
    case "!include_dir_merge_list":
      return t("Combine the lists in these files.");
    default:
      return "";
  }
}

function card(link: Link, limited: boolean, warnings: string[]) {
  const body = new MarkdownString("", true);
  body.appendMarkdown(
    (link.directory ? "$(folder)" : "$(file-code)") +
      " **" +
      link.tag +
      "**\n\n",
  );
  body.appendText(describe(link.tag));
  for (const path of link.targets.slice(0, 6)) {
    body.appendMarkdown("\n\n$(file) ");
    body.appendText(path);
  }
  if (link.targets.length > 6)
    body
      .appendMarkdown("\n\n")
      .appendText(t("… {0} more", link.targets.length - 6));
  for (const warning of warnings) {
    body.appendMarkdown("\n\n$(warning) ");
    body.appendText(warning);
  }
  if (link.problem || limited) {
    body.appendMarkdown("\n\n$(warning) ");
    body.appendText(
      link.problem ?? t("Only part of the configuration was checked."),
    );
  } else if (!link.targets.length)
    body.appendMarkdown("\n\n").appendText(t("No YAML files found."));
  return body;
}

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

  let notes = new WeakMap<
    TextDocument,
    { version: number; revision: number; links: Hover[] }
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
    const links: Hover[] = [];
    const diagnostics = source.links.flatMap((link) =>
      link.problem
        ? [
            new Diagnostic(
              range(doc, link),
              link.problem,
              DiagnosticSeverity.Warning,
            ),
          ]
        : [],
    );
    for (const ref of source.data.missingPaths(source.path)) {
      const problem = new Diagnostic(
        range(doc, ref),
        t("Enter a path after this include tag."),
        DiagnosticSeverity.Error,
      );
      problem.code = "include.missing-path";
      diagnostics.push(problem);
    }
    for (const ref of source.data.missingSecretKeys(source.path)) {
      const problem = new Diagnostic(
        range(doc, ref),
        t("Enter a key after !secret."),
        DiagnosticSeverity.Error,
      );
      problem.code = "secret.missing-key";
      diagnostics.push(problem);
    }
    diagnostics.push(...includeDiagnostics(doc, source));
    if (source.data.limited && source.path === configuration)
      diagnostics.push(
        new Diagnostic(
          new Range(0, 0, 0, 1),
          t(
            "Spook reached the include scan limit. Some files were not checked.",
          ),
          DiagnosticSeverity.Information,
        ),
      );
    const syntax = configurationYaml(doc);
    const mistakes = fileMistakes(doc, source);
    if (mistakes.length) {
      const length = doc.getText().length;
      for (const {
        start,
        end,
        message,
        original,
        evidence: below,
      } of mistakes) {
        const first = Math.max(0, Math.min(start, length - 1));
        const issue = new Diagnostic(
          new Range(
            doc.positionAt(first),
            doc.positionAt(Math.max(first + 1, end)),
          ),
          message,
          DiagnosticSeverity.Error,
        );
        issue.code = "yaml.syntax";
        if (original) originalMessages.set(issue, original);
        if (below) evidence.set(issue, below);
        diagnostics.push(issue);
      }
    } else {
      const text = doc.getText();
      if (/[&*]/.test(text)) {
        const marked = documentAnchors(doc);
        for (const issue of [
          ...marked.problems,
          ...aliasAnalysis(syntax).issues,
        ]) {
          const item = new Diagnostic(
            new Range(doc.positionAt(issue.start), doc.positionAt(issue.end)),
            issue.message,
            DiagnosticSeverity.Error,
          );
          item.code = issue.code;
          diagnostics.push(item);
        }
        // Red Hat reports these as well.
        const unused = hasYamlExtension(doc)
          ? []
          : marked.anchors.filter(({ uses }) => !uses.length);
        for (const { name, start, end } of unused) {
          const item = new Diagnostic(
            new Range(doc.positionAt(start - 1), doc.positionAt(end)),
            t("Nothing in this file uses &{0}.", name),
            DiagnosticSeverity.Hint,
          );
          item.code = "anchor.unused";
          item.tags = [DiagnosticTag.Unnecessary];
          diagnostics.push(item);
        }
      }
      const area = source.data.area(source.path);
      const migrations = await migrationsAt(doc, source, live, (data) => {
        if (!current()) return;
        watching = true;
        if (watches.get(doc)?.data === data) return;
        release(doc);
        const stop = data.observeImports(() => void check(doc));
        watches.set(doc, { data, stop });
      });
      if (!current()) return;
      for (const match of migrations) {
        if (!match.current()) return;
        const item = new Diagnostic(
          range(doc, match),
          match.message,
          match.warning ? DiagnosticSeverity.Warning : DiagnosticSeverity.Error,
        );
        item.code = {
          value: match.warning
            ? "configuration.deprecated"
            : "configuration.migrated",
          target: Uri.parse(
            referral(
              match.warning
                ? (match.history.deprecatedSource ?? match.history.source)
                : match.history.source,
            ),
          ),
        };
        const {
          version,
          source: post,
          moved,
          movedSource,
          deprecated,
          deprecatedSource,
        } = match.history;
        const note = (release: string, url: string) =>
          "[Home Assistant " +
          release +
          " release notes](" +
          referral(url) +
          ")";
        const markdown = new MarkdownString(note(version, post));
        if (deprecated && deprecatedSource)
          markdown.appendMarkdown(
            "\n\nDeprecation · " + note(deprecated, deprecatedSource),
          );
        if (moved && movedSource && movedSource !== post)
          markdown.appendMarkdown("\n\nUI setup · " + note(moved, movedSource));
        links.push(new Hover(markdown, item.range));
        diagnostics.push(item);
      }
      for (const issue of configurationTemplateProblems(
        syntax.contents,
        area ?? source.data.domain(source.path),
      )) {
        const item = new Diagnostic(
          new Range(doc.positionAt(issue.start), doc.positionAt(issue.end)),
          issue.message,
          DiagnosticSeverity.Error,
        );
        item.code = "template.configuration";
        diagnostics.push(item);
      }
      if (area)
        for (const issue of integrationProblems(syntax.contents, area)) {
          const item = new Diagnostic(
            range(doc, issue),
            issue.message,
            DiagnosticSeverity.Warning,
          );
          item.code = "configuration.integration";
          diagnostics.push(item);
        }
      for (const result of authoring(doc, area, source.path)) {
        for (const issue of result.issues) {
          diagnostics.push(
            new Diagnostic(
              new Range(doc.positionAt(issue.start), doc.positionAt(issue.end)),
              issue.message,
              DiagnosticSeverity.Warning,
            ),
          );
        }
      }
      const domain = flowContext(source);
      for (const problem of sectionProblems(doc, domain)) {
        const item = new Diagnostic(
          range(doc, problem),
          problem.message,
          problem.warning
            ? DiagnosticSeverity.Warning
            : DiagnosticSeverity.Error,
        );
        item.code = problem.code;
        diagnostics.push(item);
      }
      for (const problem of quoteProblems(doc, area, domain)) {
        const item = new Diagnostic(
          range(doc, problem),
          problem.message,
          DiagnosticSeverity.Warning,
        );
        item.code = quotesCode;
        diagnostics.push(item);
      }
      diagnostics.push(
        ...configurationTriggerIssues(doc, domain),
        ...configurationSyntaxIssues(doc, domain),
      );
    }
    diagnostics.push(...(await secretDiagnostics(doc, source)));
    if (source.current())
      diagnostics.push(...(await blueprintDiagnostics(doc, source)));
    if (!source.current() || !current()) return;
    if (!watching) release(doc);
    for (const item of diagnostics) item.source = "Spook";
    if (links.length) notes.set(doc, { version, revision, links });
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
          range(doc, ref).contains(position),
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
          const note = entry.links.find((hover) =>
            hover.range?.contains(position),
          );
          if (note) return note;
        }
        const link = source?.links.find((ref) =>
          range(doc, ref).contains(position),
        );
        if (source && link)
          return new Hover(
            card(link, source.data.limited, [
              ...firstOf(
                (source.data.includeProblems.nested.get(link) ?? []).map(
                  (issue) => issue.path + " · " + issue.message,
                ),
                3,
              ),
              ...includeSummary(link, source.data.findings),
            ]),
            range(doc, link),
          );
        const secret = source?.secretRefs.find((ref) =>
          range(doc, ref).contains(position),
        );
        if (source && secret) return secretHover(doc, source, secret);
      },
    }),
    languages.registerCompletionItemProvider(
      selector,
      {
        async provideCompletionItems(doc, position, token) {
          if (!folderOf(doc.uri) || !doc.lineAt(position).text.includes("!"))
            return;
          const source = await projects.get(doc);
          if (!source || token.isCancellationRequested) return;
          const text = doc.getText();
          const tag = tagPosition(text, doc.offsetAt(position));
          if (tag) {
            const addSpace =
              !tag.hasValue && !/[ \t]/.test(text[tag.end] ?? "");
            return tagChoices(!!blueprintDomain(source.path)).map(
              ({ name, title, description, docs }) => {
                const item = new CompletionItem(
                  name,
                  CompletionItemKind.Keyword,
                );
                item.range = new Range(
                  doc.positionAt(tag.start),
                  doc.positionAt(tag.end),
                );
                item.insertText = name + (addSpace ? " " : "");
                item.detail = title;
                item.documentation = new MarkdownString()
                  .appendText(description)
                  .appendMarkdown(
                    "\n\n[Home Assistant documentation](" +
                      documentationUrl(docs) +
                      ")",
                  );
                if (addSpace && name !== "!env_var")
                  item.command = {
                    command: "editor.action.triggerSuggest",
                    title: t("Suggest a value"),
                  };
                return item;
              },
            );
          }
          const tags = readTags(text, doc.offsetAt(position));
          if (tags.secrets[0])
            return secretSuggestions(doc, source, tags.secrets[0]);
          const ref = tags.includes[0];
          if (!ref) return;
          const items = await includeChoices(
            source.data,
            source.path,
            text,
            doc.offsetAt(position),
            ref,
          ).catch(() => []);
          if (!source.current() || token.isCancellationRequested) return;
          return items.map(
            ({ label, directory, start, end, insert, trailing, filter }) => {
              const item = new CompletionItem(
                label,
                directory ? CompletionItemKind.Folder : CompletionItemKind.File,
              );
              item.range = new Range(
                doc.positionAt(start),
                doc.positionAt(end),
              );
              item.insertText = trailing
                ? new SnippetString()
                    .appendText(insert)
                    .appendTabstop(0)
                    .appendText(trailing)
                : insert;
              item.filterText = filter;
              if (directory)
                item.command = {
                  command: "editor.action.triggerSuggest",
                  title: t("Suggest paths in this folder"),
                };
              return item;
            },
          );
        },
      },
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
