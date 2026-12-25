import {
  commands,
  Disposable,
  env,
  Selection,
  type TextEditor,
  TextEditorRevealType,
  window,
  workspace,
} from "vscode";

import { t } from "../../i18n.ts";
import { messageOf } from "../../protocol/values.ts";
import { flowContext } from "../configuration/package-scope.ts";
import type {
  configurationProjects,
  ConfigurationSource,
} from "../configuration/workspace.ts";
import { pathAt, resolvePath } from "./yaml-path.ts";

async function copyPath(editor: TextEditor) {
  const { document, selection } = editor;
  const path = pathAt(document.getText(), document.offsetAt(selection.active));
  if (!path) {
    void window.showInformationMessage(
      t("Place the cursor on a YAML key or value."),
    );
    return;
  }
  await env.clipboard.writeText(path);
  window.setStatusBarMessage(t("Spook: Copied YAML path"), 2500);
}

async function goToPath(editor: TextEditor, source?: ConfigurationSource) {
  const { document } = editor;
  const version = document.version;
  const cursor = document.offsetAt(editor.selection.active);
  const input = await window.showInputBox({
    title: t("Go to YAML Path"),
    prompt: t("Paste a YAML path or a Home Assistant validation error."),
    placeHolder: "data['actions'][0]['data']['brightness_pct']",
  });
  if (!input?.trim() || window.activeTextEditor !== editor) return;
  if (
    document.isClosed ||
    document.version !== version ||
    (source && (!workspace.isTrusted || !source.current()))
  ) {
    void window.showWarningMessage(
      t("The document or workspace changed. Look up the path again."),
    );
    return;
  }
  const location = resolvePath(
    document.getText(),
    input.trim(),
    source && { domain: flowContext(source), cursor },
  );
  if (!location) {
    void window.showInformationMessage(
      t("Could not find that path in this document."),
    );
    return;
  }
  const selection = new Selection(
    document.positionAt(location.start),
    document.positionAt(location.end),
  );
  editor.selection = selection;
  editor.revealRange(selection, TextEditorRevealType.InCenterIfOutsideViewport);

  // Without this, the focus stays in the view or status bar it started from.
  await commands.executeCommand("workbench.action.focusActiveEditorGroup");
}

export function registerPathCommands(
  projects: ReturnType<typeof configurationProjects>,
) {
  function register(
    name: string,
    run: (editor: TextEditor, source?: ConfigurationSource) => Promise<void>,
  ) {
    return commands.registerCommand(name, async () => {
      const editor = window.activeTextEditor;
      if (!editor) return;
      try {
        if (editor.document.uri.scheme === "spook") return await run(editor);
        const source = await projects.get(editor.document);
        if (editor !== window.activeTextEditor) return;
        if (!source || !source.current() || !workspace.isTrusted) {
          void window.showInformationMessage(
            t(
              "Open a Home Assistant configuration file in a trusted workspace folder.",
            ),
          );
          return;
        }
        await run(editor, source);
      } catch (error) {
        void window.showErrorMessage(
          messageOf(error, t("Could not read the YAML path.")),
        );
      }
    });
  }
  return Disposable.from(
    register("spook.copyYamlPath", copyPath),
    register("spook.goToYamlPath", goToPath),
  );
}
