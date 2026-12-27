import { commands, type TextDocument, Uri, window } from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { errorCode } from "../../protocol/values.ts";
import type { DocumentRef, Draft } from "../drafts/draft.ts";
import { showFailure } from "../open-update.ts";
import type { DraftFiles } from "./draft-files.ts";
import type { ExplorerFile } from "./explorer-model.ts";

// A button or a menu names what it works on. A shortcut and the palette do not.
type Action = (
  doc: TextDocument,
  draft: Draft,
  named: boolean,
) => Promise<void>;
type Open = () => Promise<void>;
type Target = Uri | ExplorerFile | undefined;

const hasReview = (
  error: Error,
): error is Error & { review: () => Promise<void> } =>
  "review" in error && typeof error.review === "function";

export async function reportError(
  error: unknown,
  doc?: TextDocument,
  command?: string,
) {
  const code = errorCode(error);
  if (
    command === "saveDocument" &&
    doc &&
    !doc.isClosed &&
    code === "unauthorized"
  ) {
    void window.showErrorMessage(
      t(
        "Home Assistant denied access. Your draft is still open. Reconnect with an administrator account and review it before saving again.",
      ),
    );
    return;
  }
  if (
    error instanceof Error &&
    code === "linked_file_dirty" &&
    hasReview(error)
  ) {
    const choice = await window.showWarningMessage(
      error.message,
      t("Review File"),
    );
    if (!choice) return;
    try {
      await error.review();
    } catch {
      void window.showInformationMessage(
        t("Could not open the linked file for review."),
      );
    }
    return;
  }
  if (error instanceof Error && code === "conflict") {
    if (doc?.uri.scheme !== "spook" || doc.isClosed) return;
    const compare = { title: t("Compare with Saved") };
    const choice = await window.showWarningMessage(
      error.message,
      { title: t("Resolve Changes…") },
      compare,
    );
    if (choice && !doc.isClosed) {
      await window.showTextDocument(doc);
      await commands.executeCommand(
        choice === compare ? "spook.compareDocument" : "spook.resolveChanges",
        doc.uri,
      );
    }
    return;
  }
  if (command === "saveDocument" && code === "uncertain_save") {
    void window.showWarningMessage(
      t(
        "Home Assistant did not answer, so your changes may be saved already. Your draft is still here. Spook checks it when the home is back.",
      ),
    );
    return;
  }
  showFailure(error, t("Could not edit this draft."));
}

export function documentCommands(
  { file }: Pick<DraftFiles, "file">,
  current: () => Remote | undefined,
  openReference: (
    remote: Remote,
    ref: DocumentRef,
    rename?: ExplorerFile,
  ) => Promise<TextDocument | undefined>,
  display: () => void,
  configurationFile: () => boolean,
) {
  async function resolve(target: Target, name: string) {
    const active = window.activeTextEditor?.document;
    if (!target) return active;
    if (!(target instanceof Uri)) {
      const doc = await openReference(
        target.remote,
        target.ref,
        name === "renameDocument" ? target : undefined,
      );
      if (target.remote === current()) return doc;
      return;
    }
    if (active?.uri.toString() === target.toString()) return active;
  }

  function onDraft(name: string, action: Action) {
    return async (target?: Target) => {
      let doc: TextDocument | undefined;
      try {
        doc = await resolve(target, name);
        if (!doc || doc.uri.scheme !== "spook")
          throw new Error(t("Select a Spook draft first."));
        const { draft } = file(doc.uri);
        if (
          draft.isNew &&
          ![
            "saveDocument",
            "revertLocal",
            "duplicateDocument",
            "validateDraft",
          ].includes(name)
        )
          throw new Error(t("Save this draft to Home Assistant first."));
        if (draft.busy)
          throw new Error(
            t("An operation is already in progress for this draft."),
          );
        draft.busy = true;
        try {
          await action(doc, draft, !!target);
        } finally {
          draft.busy = false;
          display();
        }
      } catch (error) {
        await reportError(error, doc, name);
      }
    };
  }

  function inActiveFile(target: Target) {
    const active = window.activeTextEditor?.document.uri;
    if (!active || active.scheme === "spook" || !configurationFile())
      return false;
    if (!target) return true;
    return target instanceof Uri && target.toString() === active.toString();
  }

  // A command can also work on a file in a configuration folder. That has no
  // draft to hold on to, so `onFile` brings its own checks.
  function command(name: string, action: Action, onFile?: Open) {
    const draftHandler = onDraft(name, action);
    const fileHandler = onFile && reporting(onFile);
    return commands.registerCommand("spook." + name, (target?: Target) =>
      fileHandler && inActiveFile(target)
        ? fileHandler()
        : draftHandler(target),
    );
  }

  return { command, onDraft };
}

function reporting(open: Open) {
  return async () => {
    try {
      await open();
    } catch (error) {
      await reportError(error);
    }
  };
}

export function openCommand(name: string, open: Open) {
  return commands.registerCommand("spook." + name, reporting(open));
}
