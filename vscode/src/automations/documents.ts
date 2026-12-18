import {
  commands,
  Range,
  Uri,
  window,
  workspace,
  WorkspaceEdit,
  type ExtensionContext,
  type TextDocument,
} from "vscode";
import type { Remote } from "../connection/session.ts";
import { render, type Draft, type EditorAPI } from "./automation.ts";
import { registerActionCompletion } from "./action-completion.ts";
import { registerLiveEditor } from "./live-editor.ts";
import { registerFiles } from "./draft-files.ts";

export function registerDocuments(context: ExtensionContext, api: EditorAPI) {
  const { attach, file, persist, comparison, lookup } = registerFiles(context);
  const live = registerLiveEditor(context, lookup);
  const actions = registerActionCompletion((uri) => lookup(uri)?.home);
  async function open() {
    const selection = await api.choose();
    if (!selection) return;
    const { home, entityId } = selection;
    const item = await api.open(home, entityId);
    const uri = await attach(home, entityId, item);
    const doc = await workspace.openTextDocument(uri);
    await window.showTextDocument(doc, { preview: false });
  }

  async function compare(doc: TextDocument, draft: Draft) {
    const item = await draft.remote(api);
    const uri = comparison(doc.uri, item);
    await commands.executeCommand(
      "vscode.diff",
      uri,
      doc.uri,
      `${draft.entityId} · ${draft.home} · Saved ↔ Draft`,
    );
  }

  async function reload(doc: TextDocument, draft: Draft) {
    const version = doc.version;
    const item = await draft.remote(api);
    const choice = await window.showWarningMessage(
      `Replace the draft of ${draft.entityId} with the saved automation from ${draft.home}?`,
      { modal: true, detail: "Local changes will be discarded." },
      "Reload",
    );
    if (!choice) return;
    if (doc.isClosed || version !== doc.version)
      throw new Error("The draft changed. Reload cancelled.");
    const edit = new WorkspaceEdit();
    edit.replace(
      doc.uri,
      new Range(doc.positionAt(0), doc.positionAt(doc.getText().length)),
      render(item.config),
    );
    if (!(await workspace.applyEdit(edit)))
      throw new Error("Could not replace the draft.");
    draft.reset(item);
    await persist(doc.uri, draft);
    if (!doc.isClosed) await doc.save();
  }

  async function save(doc: TextDocument, draft: Draft) {
    if (doc.isDirty && !(await doc.save()))
      throw new Error("Could not stage this draft locally.");
    if (doc.isClosed || doc.isDirty || doc.getText() !== draft.text)
      throw new Error(
        "The draft changed. Save again to publish the latest edit.",
      );
    if (!draft.snapshot) {
      window.setStatusBarMessage("Spook: No local changes", 2500);
      return;
    }
    const submitted = doc.getText();
    const result = await draft.publish(api, submitted);
    // A closed editor may already have been reopened with a newer local draft.
    if (!doc.isClosed) {
      live.paint(doc);
      try {
        await persist(doc.uri, draft);
      } catch {
        void window.showWarningMessage(
          "Saved to Home Assistant, but the local recovery copy could not be updated.",
        );
      }
    }
    if (!result.loaded)
      void window.showWarningMessage(
        `Saved, but reload was not confirmed. ${result.load_error ?? ""}`,
      );
    else
      window.setStatusBarMessage(
        `$(check) Saved ${draft.entityId} on ${new URL(draft.home).host}${draft.text !== submitted || doc.getText() !== submitted ? " · Newer edits remain local" : ""}`,
        4000,
      );
  }

  function command(
    name: string,
    action?: (doc: TextDocument, draft: Draft) => Promise<void>,
  ) {
    return commands.registerCommand("spook." + name, async (target?: Uri) => {
      const doc = window.activeTextEditor?.document;
      try {
        if (!action) {
          await open();
          return;
        }
        if (
          !doc ||
          doc.uri.scheme !== "spook" ||
          (target instanceof Uri && target.toString() !== doc.uri.toString())
        )
          throw new Error("Select the Spook automation draft first.");
        const { draft } = file(doc.uri);
        if (draft.busy)
          throw new Error(
            "An operation is already in progress for this automation.",
          );
        draft.busy = true;
        try {
          await action(doc, draft);
        } finally {
          draft.busy = false;
        }
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "conflict"
        ) {
          if (doc?.uri.scheme !== "spook" || doc.isClosed) return;
          const choice = await window.showWarningMessage(
            error.message,
            "Compare with Saved",
          );
          if (choice && !doc.isClosed) {
            await window.showTextDocument(doc);
            await commands.executeCommand("spook.compareAutomation", doc.uri);
          }
          return;
        }
        void window.showErrorMessage(
          error instanceof Error
            ? error.message
            : "Could not edit this automation.",
        );
      }
    });
  }

  context.subscriptions.push(
    actions.provider,
    command("openAutomation"),
    command("compareAutomation", compare),
    command("saveAutomation", save),
    command("reloadAutomation", reload),
  );
  return (remote?: Remote) => {
    live.changeHome(remote);
    actions.changeHome(remote);
  };
}
