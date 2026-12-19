import { commands, Uri, window, type TextDocument } from "vscode";
import type { Remote } from "../../connection/session.ts";
import type { DocumentRef, Draft } from "../drafts/draft.ts";
import type { DraftFiles } from "./draft-files.ts";
import type { ExplorerFile } from "./explorer-model.ts";

type Action = (doc: TextDocument, draft: Draft) => Promise<void>;
type Target = Uri | ExplorerFile | undefined;

async function reportError(
  error: unknown,
  doc?: TextDocument,
  command?: string,
) {
  if (
    command === "saveDocument" &&
    doc &&
    !doc.isClosed &&
    error instanceof Error &&
    "code" in error &&
    error.code === "unauthorized"
  ) {
    void window.showErrorMessage(
      "Home Assistant denied access. Your draft is still open. Reconnect with an administrator account and review it before saving again.",
    );
    return;
  }
  if (
    error instanceof Error &&
    "code" in error &&
    error.code === "linked_file_dirty" &&
    "review" in error &&
    typeof error.review === "function"
  ) {
    const choice = await window.showWarningMessage(
      error.message,
      "Review File",
    );
    if (choice !== "Review File") return;
    try {
      await error.review();
    } catch {
      void window.showInformationMessage(
        "Could not open the linked file for review.",
      );
    }
    return;
  }
  if (
    error instanceof Error &&
    "code" in error &&
    (error.code === "conflict" ||
      (command === "saveDocument" && error.code === "uncertain_save"))
  ) {
    if (doc?.uri.scheme !== "spook" || doc.isClosed) return;
    const choice =
      error.code === "uncertain_save"
        ? await window.showWarningMessage(
            "Home Assistant may have saved your changes. Your draft is still here. Once connected, compare the two before saving again.",
            "Compare with Saved",
          )
        : await window.showWarningMessage(
            error.message,
            "Resolve Changes…",
            "Compare with Saved",
          );
    if (choice && !doc.isClosed) {
      await window.showTextDocument(doc);
      await commands.executeCommand(
        choice === "Compare with Saved"
          ? "spook.compareDocument"
          : "spook.resolveChanges",
        doc.uri,
      );
    }
    return;
  }
  void window.showErrorMessage(
    error instanceof Error ? error.message : "Could not edit this draft.",
  );
}

export function documentCommands(
  { mounted, file }: Pick<DraftFiles, "mounted" | "file">,
  current: () => Remote | undefined,
  openReference: (
    remote: Remote,
    ref: DocumentRef,
  ) => Promise<TextDocument | undefined>,
  display: () => void,
) {
  async function resolve(target: Target) {
    const active = window.activeTextEditor?.document;
    if (!target) return active;
    if (!(target instanceof Uri)) {
      const doc = await openReference(target.remote, target.ref);
      if (target.remote === current()) return doc;
      return;
    }
    if (active?.uri.toString() === target.toString()) return active;
    if (!mounted.path(target)) return;
    const remote = current();
    const entry = await mounted.entry(target);
    if (!remote || current() !== remote) return;
    const doc = await openReference(remote, entry.ref);
    if (current() === remote && doc?.uri.toString() === target.toString())
      return doc;
  }

  return function command(name: string, action: Action) {
    return commands.registerCommand(
      "spook." + name,
      async (target?: Target) => {
        let doc: TextDocument | undefined;
        try {
          doc = await resolve(target);
          if (!doc || doc.uri.scheme !== "spook")
            throw new Error("Select a Spook draft first.");
          const { draft } = file(doc.uri);
          if (
            draft.isNew &&
            !["saveDocument", "revertLocal", "duplicateDocument"].includes(name)
          )
            throw new Error("Save this draft to Home Assistant first.");
          if (draft.busy)
            throw new Error(
              "An operation is already in progress for this draft.",
            );
          draft.busy = true;
          try {
            await action(doc, draft);
          } finally {
            draft.busy = false;
            display();
          }
        } catch (error) {
          await reportError(error, doc, name);
        }
      },
    );
  };
}

export function openCommand(name: string, open: () => Promise<void>) {
  return commands.registerCommand("spook." + name, async () => {
    try {
      await open();
    } catch (error) {
      await reportError(error);
    }
  });
}
