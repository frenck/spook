import {
  commands,
  type TextDocument,
  type Uri,
  window,
  workspace,
} from "vscode";

import type { Draft } from "../drafts/draft.ts";

function setContext(name: string, value: unknown) {
  void commands.executeCommand("setContext", name, value);
}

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
    setContext("spook.inlineTemplate", next);
  }

  function updateDraft(doc?: TextDocument) {
    const draft = doc && lookup(doc.uri);
    setContext("spook.draftKind", draft?.kind ?? "");
    setContext("spook.newDraft", !!draft?.isNew);
    setContext(
      "spook.newDebugDraft",
      !!draft?.isNew &&
        (draft.kind === "script" || draft.kind === "automation"),
    );
    // Breakpoint contributions use the global context, outside the editor.
    setContext(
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
