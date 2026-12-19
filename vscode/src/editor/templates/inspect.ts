import {
  commands,
  Uri,
  ViewColumn,
  window,
  workspace,
  type ExtensionContext,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import type { ResolveSource } from "../completion/source.ts";
import { decodedTemplate, selectedTemplate } from "./decoded.ts";
import { renderOnce, renderedText } from "./render.ts";

export function registerTemplateInspection(
  context: ExtensionContext,
  current: () => Remote | undefined,
  resolve: ResolveSource,
) {
  const snapshots = new Map<string, string>();
  const scheme = "spook-template";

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

  async function inspect(render: boolean) {
    const editor = window.activeTextEditor;
    if (!editor) return;
    const { document, selection } = editor;
    const start = document.offsetAt(selection.start);
    const end = document.offsetAt(selection.end);
    const remote = current();
    const source = await resolve(document, start);
    if (
      !source?.current() ||
      end > source.start + source.text.length ||
      !selection.isEqual(editor.selection) ||
      window.activeTextEditor !== editor
    )
      return;
    const offset = start - source.start;
    const template =
      render && !selection.isEmpty
        ? selectedTemplate(source.text, offset, end - source.start)
        : decodedTemplate(source.text, offset)?.value;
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
    const result = await renderOnce(remote.client, template);
    if (remote === current() && source.current())
      await show(
        "Template result",
        remote.name + "\n\n" + renderedText(result),
      );
  }

  context.subscriptions.push(
    workspace.registerTextDocumentContentProvider(scheme, {
      provideTextDocumentContent: (uri) => snapshots.get(uri.toString()),
    }),
    workspace.onDidCloseTextDocument((doc) =>
      snapshots.delete(doc.uri.toString()),
    ),
    commands.registerCommand("spook.decodeTemplate", () => inspect(false)),
    commands.registerCommand("spook.renderTemplate", () => inspect(true)),
  );
}
