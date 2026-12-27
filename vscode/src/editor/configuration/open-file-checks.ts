import {
  Hover,
  languages,
  type Position,
  type TextDocument,
  workspace,
  type WorkspaceFolder,
} from "vscode";

import type { HomeData } from "../home/home-data.ts";
import { calmProblems } from "../validation/calm/calm-problems.ts";
import { syntaxProblems } from "../yaml/syntax-problems.ts";
import { migrationsAt } from "./authoring/migration-check.ts";
import {
  migrationDiagnostic,
  migrationNotes,
} from "./authoring/migration-notes.ts";
import { blueprintDiagnostics } from "./blueprints/diagnostics.ts";
import type { BlueprintHome } from "./blueprints/editor.ts";
import {
  anchorChecks,
  contentChecks,
  includeChecks,
  syntaxChecks,
} from "./file-checks.ts";
import type { fileProviders } from "./file-providers.ts";
import { idProblems } from "./ids/problems.ts";
import { secretDiagnostics } from "./secret-editor.ts";
import { type ConfigurationProjects, folderOf } from "./workspace.ts";

// The problems of every configuration file that is open.
export class OpenFileChecks {
  private readonly projects: ConfigurationProjects;
  private readonly providers: ReturnType<typeof fileProviders>;
  private readonly live: BlueprintHome;
  private readonly problems = syntaxProblems(
    languages,
    calmProblems("spook.includes"),
  );
  // A check started for another connection has nothing to say anymore.
  private connection = 0;
  private readonly revisions = new WeakMap<TextDocument, number>();
  // The release notes behind a problem, for the hover on it.
  private notes = new WeakMap<
    TextDocument,
    { version: number; revision: number; hovers: Hover[] }
  >();
  // Which integrations a home imported decides about some of the problems.
  private readonly watches = new Map<
    TextDocument,
    { data: HomeData; stop: () => void }
  >();

  constructor(
    projects: ConfigurationProjects,
    providers: ReturnType<typeof fileProviders>,
    live: BlueprintHome,
  ) {
    this.projects = projects;
    this.providers = providers;
    this.live = live;
  }

  checkAll() {
    for (const doc of workspace.textDocuments)
      if (folderOf(doc.uri)) void this.check(doc);
  }

  noteAt(doc: TextDocument, position: Position) {
    const entry = this.notes.get(doc);
    if (
      entry?.version !== doc.version ||
      entry.revision !== this.revisions.get(doc)
    )
      return;
    return entry.hovers.find((hover) => hover.range?.contains(position));
  }

  forgetNotes(folder: WorkspaceFolder) {
    for (const doc of workspace.textDocuments)
      if (folderOf(doc.uri) === folder) this.notes.delete(doc);
  }

  forgetHome() {
    this.connection++;
    this.notes = new WeakMap();
    for (const doc of this.watches.keys()) this.stopWatching(doc);
  }

  close(doc: TextDocument) {
    this.stopWatching(doc);
    this.problems.delete(doc.uri);
  }

  clear() {
    this.problems.clear();
  }

  dispose() {
    this.problems.dispose();
    this.forgetHome();
  }

  private stopWatching(doc: TextDocument) {
    this.watches.get(doc)?.stop();
    this.watches.delete(doc);
  }

  private watch(doc: TextDocument, data: HomeData) {
    if (this.watches.get(doc)?.data === data) return;
    this.stopWatching(doc);
    const stop = data.observeImports(() => void this.check(doc));
    this.watches.set(doc, { data, stop });
  }

  private async check(doc: TextDocument) {
    const revision = (this.revisions.get(doc) ?? 0) + 1;
    this.revisions.set(doc, revision);
    const { connection } = this;
    const { version } = doc;
    let watching = false;
    const source = await this.projects.get(doc);
    const current = () =>
      !doc.isClosed &&
      doc.version === version &&
      connection === this.connection &&
      this.revisions.get(doc) === revision;
    if (!current()) return;
    this.providers.update(doc, source);
    if (!source) {
      this.problems.delete(doc.uri);
      this.stopWatching(doc);
      return;
    }

    const hovers: Hover[] = [];
    const diagnostics = includeChecks(doc, source);
    const mistakes = syntaxChecks(doc, source);
    diagnostics.push(...mistakes);
    // A file that cannot be read says nothing about what is in it.
    if (!mistakes.length) {
      diagnostics.push(...anchorChecks(doc));

      const migrations = await migrationsAt(doc, source, this.live, (data) => {
        if (!current()) return;
        watching = true;
        this.watch(doc, data);
      });
      if (!current() || !migrations.every((match) => match.current())) return;
      for (const match of migrations) {
        const item = migrationDiagnostic(doc, match);
        diagnostics.push(item);
        hovers.push(new Hover(migrationNotes(match), item.range));
      }

      diagnostics.push(
        ...contentChecks(doc, source),
        ...(await idProblems(doc, source)),
      );
    }

    diagnostics.push(...(await secretDiagnostics(doc, source)));
    if (source.current())
      diagnostics.push(...(await blueprintDiagnostics(doc, source)));
    if (!source.current() || !current()) return;
    if (!watching) this.stopWatching(doc);
    for (const item of diagnostics) item.source = "Spook";
    if (hovers.length) this.notes.set(doc, { version, revision, hovers });
    else this.notes.delete(doc);
    this.problems.set(doc.uri, diagnostics);
  }
}
