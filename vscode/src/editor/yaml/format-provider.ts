import {
  Disposable,
  languages,
  Range,
  RelativePattern,
  TextEdit,
  workspace,
  type CancellationToken,
  type TextDocument,
  type Uri,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import type { Draft } from "../drafts/draft.ts";
import type {
  ConfigurationSource,
  configurationProjects,
} from "../configuration/workspace.ts";
import {
  formatConfiguration,
  formatConfigurationRange,
  formatRange,
  formatYaml,
} from "./format.ts";
import { registerColors } from "./colors.ts";
import { formatTemplates } from "../templates/template-format.ts";

async function formattedTemplate(remote: Remote, template: string) {
  const reply = await remote.client.request<{
    formatted?: unknown;
    changed?: unknown;
    error?: unknown;
  }>("spook/template/format", { template });
  if (
    !reply?.error &&
    reply?.changed === true &&
    typeof reply.formatted === "string"
  )
    return reply.formatted;
}

export function registerFormatting(
  lookup: (uri: Uri) => Draft | undefined,
  current: () => Remote | undefined,
) {
  async function edits(
    doc: TextDocument,
    token: CancellationToken,
    range?: Range,
  ) {
    const draft = lookup(doc.uri);
    if (!draft) return [];
    const remote = current();
    const version = doc.version;
    const text = doc.getText();
    const selection = range && {
      start: doc.offsetAt(range.start),
      end: doc.offsetAt(range.end),
    };
    let output = text;
    if (
      remote &&
      remote.home === draft.home &&
      draft.kind !== "dashboard" &&
      remote.client.result.capabilities.includes("template.format") &&
      workspace.isTrusted &&
      workspace.getConfiguration("spook.templates").get("format", true)
    ) {
      // A slow home should not hold up local formatting or format-on-save.
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        output = await Promise.race([
          formatTemplates(
            text,
            (value) => formattedTemplate(remote, value),
            selection,
          ),
          new Promise<string>((resolve) => {
            timer = setTimeout(() => resolve(text), 1500);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
    if (
      token.isCancellationRequested ||
      doc.isClosed ||
      doc.version !== version ||
      current() !== remote
    )
      return [];
    const start = selection?.start ?? 0;
    const suffix = selection ? text.length - selection.end : 0;
    output = selection
      ? formatRange(output, start, output.length - suffix)
      : (formatYaml(output) ?? output);
    if (output === text) return [];
    return [
      TextEdit.replace(
        range ?? new Range(doc.positionAt(0), doc.positionAt(text.length)),
        output.slice(start, output.length - suffix),
      ),
    ];
  }
  const selector = { scheme: "spook" };
  return Disposable.from(
    languages.registerDocumentFormattingEditProvider(selector, {
      provideDocumentFormattingEdits: (doc, _, token) => edits(doc, token),
    }),
    languages.registerDocumentRangeFormattingEditProvider(selector, {
      provideDocumentRangeFormattingEdits: (doc, range, _, token) =>
        edits(doc, token, range),
    }),
  );
}

// A global YAML selector would make VS Code offer Spook as a formatter in
// unrelated projects. Register only the open files owned by the configuration.
export function configurationFormatting(
  projects: ReturnType<typeof configurationProjects>,
) {
  const registrations = new Map<TextDocument, Disposable>();
  function remove(doc: TextDocument) {
    registrations.get(doc)?.dispose();
    registrations.delete(doc);
  }
  function update(doc: TextDocument, source?: ConfigurationSource) {
    if (!source || doc.isClosed) return remove(doc);
    if (registrations.has(doc) || /[\[\]{}*?]/.test(source.path)) return;
    const selector = {
      scheme: doc.uri.scheme,
      pattern: new RelativePattern(source.folder, source.path),
    };
    async function edits(
      target: TextDocument,
      token: CancellationToken,
      range?: Range,
    ) {
      if (
        target !== doc ||
        !(await projects.get(doc)) ||
        token.isCancellationRequested
      )
        return [];
      const text = doc.getText();
      const start = range ? doc.offsetAt(range.start) : 0;
      const end = range ? doc.offsetAt(range.end) : text.length;
      const output = range
        ? formatConfigurationRange(text, start, end)
        : formatConfiguration(text);
      if (!output || output === text) return [];
      return [
        TextEdit.replace(
          range ?? new Range(doc.positionAt(0), doc.positionAt(end)),
          output.slice(start, output.length - (text.length - end)),
        ),
      ];
    }
    registrations.set(
      doc,
      Disposable.from(
        registerColors({ projects, doc, selector }),
        languages.registerDocumentFormattingEditProvider(selector, {
          provideDocumentFormattingEdits: (target, _, token) =>
            edits(target, token),
        }),
        languages.registerDocumentRangeFormattingEditProvider(selector, {
          provideDocumentRangeFormattingEdits: (target, range, _, token) =>
            edits(target, token, range),
        }),
      ),
    );
  }
  return {
    update,
    remove,
    dispose() {
      for (const doc of registrations.keys()) remove(doc);
    },
  };
}
