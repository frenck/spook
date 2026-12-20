import { matchesInspection } from "./inspection-target.ts";
import {
  commands,
  EventEmitter,
  Uri,
  ViewColumn,
  window,
  workspace,
  type ExtensionContext,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import type { ResolveSource } from "../completion/source.ts";
import { decodedTemplate, selectedTemplate, templateText } from "./decoded.ts";
import { renderOnce, renderedText } from "./render.ts";

export function registerTemplateInspection(
  context: ExtensionContext,
  current: () => Remote | undefined,
  resolve: ResolveSource,
) {
  const snapshots = new Map<string, string>();
  const scheme = "spook-template";
  const changed = new EventEmitter<Uri>();
  let pending: AbortController | undefined;

  function cancel() {
    pending?.abort();
    pending = undefined;
  }

  function clear() {
    cancel();
    const previous = [...snapshots.keys()];
    snapshots.clear();
    for (const address of previous) changed.fire(Uri.parse(address));
  }

  async function show(title: string, text: string) {
    const uri = Uri.from({
      scheme,
      authority: crypto.randomUUID(),
      path: "/" + title + ".txt",
    });
    snapshots.set(uri.toString(), text);
    try {
      await window.showTextDocument(uri, {
        viewColumn: ViewColumn.Beside,
        preview: true,
        preserveFocus: true,
      });
    } catch {
      snapshots.delete(uri.toString());
      void window.showErrorMessage("Could not open the template preview.");
    }
  }

  async function inspect(render: boolean, guard: unknown) {
    const editor = window.activeTextEditor;
    if (!editor || !matchesInspection(editor, guard)) return;
    cancel();
    const request = (pending = new AbortController());
    try {
      const { document, selection } = editor;
      const version = document.version;
      const start = document.offsetAt(selection.start);
      const end = document.offsetAt(selection.end);
      const remote = current();
      const source = await resolve(document, start);
      const valid = () =>
        !request.signal.aborted &&
        !document.isClosed &&
        document.version === version &&
        window.activeTextEditor === editor &&
        editor.document === document &&
        selection.isEqual(editor.selection) &&
        source?.current();
      if (
        !source ||
        !valid() ||
        start < source.start ||
        end > source.start + source.text.length
      )
        return;
      const offset = start - source.start;
      const text = templateText(source, document);
      const template =
        render && !selection.isEmpty
          ? selectedTemplate(text, offset, end - source.start)
          : decodedTemplate(text, offset)?.value;
      if (!template) {
        void window.showInformationMessage(
          render
            ? "Select a Jinja expression or place the cursor inside a YAML template."
            : "Place the cursor inside a YAML scalar containing a template.",
        );
        return;
      }
      if (!render) {
        return show(
          "Decoded template",
          template + "\n\nEscaped value\n\n" + JSON.stringify(template),
        );
      }
      if (
        !remote ||
        !workspace.isTrusted ||
        !source.data ||
        remote !== current()
      ) {
        void window.showInformationMessage(
          "Connect to the home linked to this document in a trusted workspace.",
        );
        return;
      }
      const result = await renderOnce(
        remote.client,
        template,
        undefined,
        request.signal,
      );
      if (remote !== current() || !workspace.isTrusted || !valid()) return;
      const lines = [remote.name];
      if (
        !source.templateFlow &&
        !source.templateEntity &&
        (source.kind === "script" || source.kind === "automation")
      ) {
        const inputs =
          source.kind === "script" ? "script inputs" : "trigger data";
        lines.push(
          "This preview runs no actions.\n" +
            `It has no ${inputs}, run variables or action responses.\n` +
            "Open a recorded run to inspect its variables.",
        );
      }
      lines.push(renderedText(result));
      await show("Template result", lines.join("\n\n"));
    } finally {
      if (pending === request) pending = undefined;
    }
  }

  context.subscriptions.push(
    changed,
    { dispose: cancel },
    window.onDidChangeActiveTextEditor(cancel),
    window.onDidChangeTextEditorSelection((event) => {
      if (event.textEditor === window.activeTextEditor) cancel();
    }),
    workspace.onDidChangeTextDocument((event) => {
      if (
        event.document === window.activeTextEditor?.document &&
        event.contentChanges.length
      )
        cancel();
    }),
    workspace.registerTextDocumentContentProvider(scheme, {
      onDidChange: changed.event,
      provideTextDocumentContent: (uri) => snapshots.get(uri.toString()) ?? "",
    }),
    workspace.onDidCloseTextDocument((doc) =>
      snapshots.delete(doc.uri.toString()),
    ),
    commands.registerCommand("spook.decodeTemplate", (guard) =>
      inspect(false, guard),
    ),
    commands.registerCommand("spook.renderTemplate", (guard) =>
      inspect(true, guard),
    ),
  );
  return clear;
}
