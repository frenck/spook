import {
  commands,
  Disposable,
  env,
  Selection,
  TextEditorRevealType,
  window,
  type TextEditor,
} from "vscode";
import { pathAt, resolvePath } from "./yaml-path.ts";

async function copyPath(editor: TextEditor) {
  const { document, selection } = editor;
  const path = pathAt(document.getText(), document.offsetAt(selection.active));
  if (!path) {
    void window.showInformationMessage(
      "Place the cursor on a YAML key or value.",
    );
    return;
  }
  await env.clipboard.writeText(path);
  window.setStatusBarMessage("Spook: Copied YAML path", 2500);
}

async function goToPath(editor: TextEditor) {
  const { document } = editor;
  const version = document.version;
  const input = await window.showInputBox({
    title: "Go to YAML Path",
    prompt:
      "Paste a YAML path or a Home Assistant validation error for this draft.",
    placeHolder: "data['actions'][0]['data']['brightness_pct']",
  });
  if (!input?.trim() || window.activeTextEditor !== editor) return;
  if (document.isClosed || document.version !== version) {
    void window.showWarningMessage(
      "The draft changed. Look up the path again.",
    );
    return;
  }
  const location = resolvePath(document.getText(), input.trim());
  if (!location) {
    void window.showInformationMessage(
      "Could not find that path in this draft.",
    );
    return;
  }
  const selection = new Selection(
    document.positionAt(location.start),
    document.positionAt(location.end),
  );
  editor.selection = selection;
  editor.revealRange(selection, TextEditorRevealType.InCenterIfOutsideViewport);
}

export function registerPathCommands() {
  function register(name: string, run: (editor: TextEditor) => Promise<void>) {
    return commands.registerCommand(name, async () => {
      const editor = window.activeTextEditor;
      if (editor?.document.uri.scheme !== "spook") return;
      try {
        await run(editor);
      } catch (error) {
        void window.showErrorMessage(
          error instanceof Error
            ? error.message
            : "Could not read the YAML path.",
        );
      }
    });
  }
  return Disposable.from(
    register("spook.copyYamlPath", copyPath),
    register("spook.goToYamlPath", goToPath),
  );
}
