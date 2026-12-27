import { type TextDocument, type Uri, window, workspace } from "vscode";

import { setContext } from "../../context-key.ts";
import type { Draft } from "../drafts/draft.ts";

// What menus, keyboard shortcuts and help know about the active editor.
export function editorContext(
  lookup: (uri: Uri) => Draft | undefined,
  configurationFile: () => boolean,
) {
  let inlineTemplate = false;

  // Runs with every move of the cursor, so it only looks at that line.
  function updateTemplate() {
    const editor = window.activeTextEditor;
    const doc = editor?.document;
    const next =
      !!editor &&
      !!doc &&
      workspace.isTrusted &&
      (doc.uri.scheme === "spook" || configurationFile()) &&
      /\{[{%#]/.test(doc.lineAt(editor.selection.active.line).text);
    if (next === inlineTemplate) return;
    inlineTemplate = next;
    void setContext("spook.inlineTemplate", next);
  }

  function updateDraft(doc?: TextDocument) {
    const draft = doc && lookup(doc.uri);
    void setContext("spook.draftKind", draft?.kind ?? "");
    void setContext("spook.newDraft", !!draft?.isNew);
    void setContext(
      "spook.newDebugDraft",
      !!draft?.isNew &&
        (draft.kind === "script" || draft.kind === "automation"),
    );
    // Breakpoint contributions use the global context, outside the editor.
    void setContext(
      "spook.debugDocument",
      doc?.uri.scheme === "spook" &&
        !!draft &&
        !draft.isNew &&
        draft.kind !== "dashboard" &&
        draft.kind !== "scene",
    );
  }

  return {
    updateTemplate,
    updateDraft,
    inTemplate: () => inlineTemplate,
  };
}
