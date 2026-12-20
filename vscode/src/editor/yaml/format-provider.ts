import {
  commands,
  Disposable,
  languages,
  Range,
  TextEdit,
  window,
  workspace,
  type CancellationToken,
  type TextDocument,
  type Uri,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import type { Draft } from "../drafts/draft.ts";
import type { ConfigurationFile } from "../configuration/file-providers.ts";
import type {
  configurationProjects,
  ConfigurationSource,
} from "../configuration/workspace.ts";
import {
  formatConfiguration,
  formatConfigurationRange,
  formatRange,
  formatYaml,
} from "./format.ts";
import { formatTemplates } from "../templates/template-format.ts";

function included(source: ConfigurationSource | undefined) {
  return !!source?.data.parents(source.path).some(({ link }) => !link.problem);
}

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
  projects: ReturnType<typeof configurationProjects>,
) {
  // Use Spook's local formatter directly, regardless of the default YAML
  // formatter. This command never sends the document's templates to a home.
  async function formatActive() {
    const editor = window.activeTextEditor;
    if (!editor || !workspace.isTrusted) return;
    const doc = editor.document;
    const version = doc.version;
    const managed = doc.uri.scheme === "spook";
    const draft = managed ? lookup(doc.uri) : undefined;
    const source = managed ? undefined : await projects.get(doc);
    if (
      editor !== window.activeTextEditor ||
      doc.isClosed ||
      doc.version !== version ||
      !workspace.isTrusted ||
      (source && !source.current())
    )
      return;
    if (!source && !draft) {
      void window.showInformationMessage(
        "Open a Home Assistant configuration file or a managed Spook draft.",
      );
      return;
    }
    const text = doc.getText();
    const output = draft
      ? formatYaml(text)
      : formatConfiguration(text, included(source));
    if (output === undefined) {
      void window.showInformationMessage(
        "Spook could not safely format this YAML. The document was left unchanged.",
      );
      return;
    }
    if (output === text) return;
    const range = new Range(doc.positionAt(0), doc.positionAt(text.length));
    const applied = await editor.edit((edit) => edit.replace(range, output), {
      undoStopBefore: true,
      undoStopAfter: true,
    });
    if (!applied)
      void window.showWarningMessage("Spook could not apply the formatting.");
  }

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
            draft.kind === "dashboard",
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
    commands.registerCommand("spook.formatConfiguration", formatActive),
    languages.registerDocumentFormattingEditProvider(selector, {
      provideDocumentFormattingEdits: (doc, _, token) => edits(doc, token),
    }),
    languages.registerDocumentRangeFormattingEditProvider(selector, {
      provideDocumentRangeFormattingEdits: (doc, range, _, token) =>
        edits(doc, token, range),
    }),
  );
}

export function registerConfigurationFormatting(local: ConfigurationFile) {
  const { doc, selector } = local;
  async function edits(
    target: TextDocument,
    token: CancellationToken,
    range?: Range,
  ) {
    const version = doc.version;
    const source = await local.source(target);
    if (
      !source?.current() ||
      doc.version !== version ||
      doc.isClosed ||
      token.isCancellationRequested
    )
      return [];
    const text = doc.getText();
    const start = range ? doc.offsetAt(range.start) : 0;
    const end = range ? doc.offsetAt(range.end) : text.length;
    const output = range
      ? formatConfigurationRange(text, start, end, included(source))
      : formatConfiguration(text, included(source));
    if (!output || output === text) return [];
    return [
      TextEdit.replace(
        range ?? new Range(doc.positionAt(0), doc.positionAt(end)),
        output.slice(start, output.length - (text.length - end)),
      ),
    ];
  }
  return Disposable.from(
    languages.registerDocumentFormattingEditProvider(selector, {
      provideDocumentFormattingEdits: (target, _, token) =>
        edits(target, token),
    }),
    languages.registerDocumentRangeFormattingEditProvider(selector, {
      provideDocumentRangeFormattingEdits: (target, range, _, token) =>
        edits(target, token, range),
    }),
  );
}
