import { DiagnosticSeverity, type TextDocument } from "vscode";

import type { registerLinkedEditor } from "../configuration/linked-editor.ts";
import {
  configurationYaml,
  type ValidationSection,
} from "../configuration/sections.ts";
import { folderOf } from "../configuration/workspace.ts";
import { localScriptInputProblems } from "../scripts/input-check.ts";
import { calmProblems } from "../validation/calm/calm-problems.ts";
import type { visibleCapabilities } from "../validation/capabilities/visible.ts";
import {
  checksNamesAndFields,
  diagnosticsFor,
  liveDiagnostics,
} from "./live-diagnostics.ts";

type ResolveFile = ReturnType<typeof registerLinkedEditor>["forValidation"];
type FileSource = NonNullable<Awaited<ReturnType<ResolveFile>>>;

type FileCheckHost = {
  linked: ResolveFile;
  capabilities: ReturnType<typeof visibleCapabilities>;
  preview: (doc: TextDocument) => Promise<void>;
  visible: () => Set<TextDocument>;
};

// The names, fields and values in the configuration files on the screen.
export class FileInputChecks {
  private readonly host: FileCheckHost;
  private readonly problems = calmProblems("spook.configurationInputs");
  private revision = 0;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(host: FileCheckHost) {
    this.host = host;
  }

  refresh() {
    clearTimeout(this.timer);
    const request = ++this.revision;
    this.timer = setTimeout(() => {
      const shown = this.host.visible();
      this.problems.keep(shown);
      for (const doc of shown)
        if (folderOf(doc.uri)) {
          void this.check(doc, request);
          void this.host.preview(doc);
        }
    }, 350);
  }

  clear() {
    this.problems.clear();
  }

  dispose() {
    this.revision++;
    clearTimeout(this.timer);
    this.problems.dispose();
  }

  private async check(doc: TextDocument, request: number) {
    const { linked, capabilities } = this.host;
    const { version } = doc;
    const source = await linked(doc);
    if (request !== this.revision) return;
    if (!source) {
      this.problems.delete(doc.uri);
      return capabilities.set(doc);
    }
    const cancelled = () =>
      request !== this.revision ||
      doc.isClosed ||
      doc.version !== version ||
      !source.current();
    if (cancelled()) return;
    // An unfinished line can hide whole sections. Nothing is known about the
    // others then, so what they showed stays.
    if (configurationYaml(doc).errors.length || source.mistakes().length)
      return;

    const { data } = source;
    if (!data) {
      capabilities.set(doc);
      return this.checkLocalScripts(doc, source, cancelled);
    }
    let sections: ValidationSection[] = source.sections;
    if (source.dashboard) {
      const text = doc.getText();
      sections = [{ kind: "dashboard", text, start: 0, end: text.length }];
    }
    const results = await liveDiagnostics(
      doc,
      data,
      sections,
      cancelled,
      (entities) => capabilities.set(doc, data, entities),
    );
    if (!cancelled()) this.problems.set(doc.uri, results);
  }

  // Without a home, the files here still say what their own scripts take.
  private async checkLocalScripts(
    doc: TextDocument,
    { readScript, sections }: FileSource,
    cancelled: () => boolean,
  ) {
    if (
      !readScript ||
      !checksNamesAndFields() ||
      !sections.some((section) => section.text.includes("script."))
    )
      return this.problems.delete(doc.uri);

    // Files that cannot be read now give no problems.
    const issues = await localScriptInputProblems(
      sections,
      readScript,
      cancelled,
    ).catch(() => []);
    if (cancelled()) return;
    const diagnostic = diagnosticsFor(doc);
    this.problems.set(
      doc.uri,
      issues.map((issue) => diagnostic(issue, DiagnosticSeverity.Warning)),
    );
  }
}
