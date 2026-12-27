import {
  commands,
  type ExtensionContext,
  extensions,
  type TextDocument,
  window,
} from "vscode";

import { t } from "../../i18n.ts";

const helper = "keesschollaart.vscode-home-assistant";
const key = "spook.configHelperHint";

// Home Assistant Config Helper checks every file in its own language, and Spook
// checks the same files. Say it once, and leave the choice to the person.
export function registerConfigHelperHint(
  { globalState, subscriptions }: ExtensionContext,
  recognized: (doc: TextDocument) => Promise<boolean>,
) {
  if (globalState.get(key)) return;
  let told = false;

  async function look(doc: TextDocument | undefined) {
    const both = () =>
      !told &&
      !!doc &&
      !doc.isClosed &&
      doc.languageId === "home-assistant" &&
      window.activeTextEditor?.document === doc &&
      !!extensions.getExtension(helper);
    if (!doc || !both() || !(await recognized(doc)) || !both()) return;

    told = true;
    // Another window can have said it since this one opened.
    if (globalState.get(key)) return;
    await globalState.update(key, true);

    const show = t("Show in Extensions");
    const choice = await window.showInformationMessage(
      t(
        "Home Assistant Config Helper checks this file too, so you can see the same problem twice. To see it once, disable Config Helper for this workspace.",
      ),
      show,
    );
    if (choice === show)
      await commands.executeCommand(
        "workbench.extensions.search",
        "@id:" + helper,
      );
  }

  subscriptions.push(
    window.onDidChangeActiveTextEditor((editor) => {
      void look(editor?.document);
    }),
  );
  void look(window.activeTextEditor?.document);
}
