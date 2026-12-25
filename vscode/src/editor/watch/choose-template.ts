import { type TextEditor, window, workspace } from "vscode";

import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { ResolveSource } from "../completion/source.ts";
import {
  decodedTemplate,
  sectionText,
  selectedTemplate,
} from "../templates/decoded.ts";
import { canWatch } from "./storage.ts";

// The template the cursor is in, or the selected one. Without a value, the
// person was told why there is none, or something else came in between.
export async function templateAtCursor(
  editor: TextEditor,
  resolve: ResolveSource,
  connected: () => boolean,
) {
  const { document, selection } = editor;
  const start = document.offsetAt(selection.start);
  const end = document.offsetAt(selection.end);
  const { version } = document;
  const source = await resolve(document, start);
  const valid = () =>
    connected() &&
    workspace.isTrusted &&
    !document.isClosed &&
    document.version === version &&
    editor.document === document &&
    (!source || source.current()) &&
    window.activeTextEditor === editor &&
    selection.isEqual(editor.selection);
  if (!valid()) return;
  if (!source?.data) {
    void window.showInformationMessage(
      t("Connect to the home linked to this document."),
    );
    return;
  }

  const yaml = sectionText(source, document);
  const template = selection.isEmpty
    ? decodedTemplate(yaml, start - source.start)?.value
    : selectedTemplate(yaml, start - source.start, end - source.start);
  if (!canWatch(template)) {
    void window.showInformationMessage(
      t(
        "Select a template or place the cursor inside one. Watch accepts up to 4096 characters without secrets.",
      ),
    );
    return;
  }
  return { template, valid, whole: selection.isEmpty };
}

// A template can read everything in the home, so nothing is sent without a yes.
export async function mayWatch(remote: Remote, whole: boolean) {
  const choice = await window.showInformationMessage(
    t("Send this template to {0} while Watch is visible?", homeName(remote)),
    {
      modal: true,
      detail:
        (whole ? t("Watch uses the entire YAML value.") + " " : "") +
        t(
          "It stays in Watch until you remove it or sign out. VS Code keeps its text with your other secrets, so it goes on after a restart. If VS Code cannot keep secrets here, it lasts until you close this window.",
        ),
    },
    t("Watch"),
  );
  return !!choice;
}
