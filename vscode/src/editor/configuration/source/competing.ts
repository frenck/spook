import {
  commands,
  type ExtensionContext,
  StatusBarAlignment,
  type TextDocument,
  window,
  workspace,
  type WorkspaceFolder,
} from "vscode";

import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import { CodedError } from "../../../protocol/values.ts";
import { accessible } from "../../accessibility.ts";
import type { Draft } from "../../drafts/draft.ts";
import { firstOf } from "../../first-of.ts";
import type { DraftFiles } from "../../workspace/draft-files.ts";
import { managedEdits, managedFile } from "./managed-edits.ts";

export function registerCompetingEdits(
  context: ExtensionContext,
  current: () => Remote | undefined,
  linked: (folder: WorkspaceFolder) => boolean,
  files: Pick<DraftFiles, "lookup" | "onDraftChange">,
) {
  const status = window.createStatusBarItem(
    "spook.competingEdits",
    StatusBarAlignment.Left,
    90,
  );
  status.name = t("Spook linked file changes");

  function source(doc: TextDocument) {
    const { uri } = doc;
    if (
      doc.isClosed ||
      !workspace.isTrusted ||
      uri.scheme === "spook" ||
      uri.query ||
      uri.fragment
    )
      return;
    const kind = uri.path.endsWith("/automations.yaml")
      ? "automation"
      : uri.path.endsWith("/scripts.yaml")
        ? "script"
        : uri.path.endsWith("/scenes.yaml")
          ? "scene"
          : undefined;
    if (!kind) return;
    const folder = workspace.getWorkspaceFolder(uri);
    if (
      folder &&
      folder.uri.scheme === uri.scheme &&
      (folder.uri.authority === uri.authority ||
        (uri.scheme === "spook-config" &&
          folder.uri.authority.toLowerCase() ===
            uri.authority.toLowerCase())) &&
      folder.uri.path.replace(/\/$/, "") + "/" + managedFile(kind) ===
        uri.path &&
      linked(folder)
    )
      return kind;
    return;
  }

  // Home Assistant rewrites the whole file even for an unrelated item.
  function competing(draft: Draft) {
    if (draft.kind === "dashboard" || draft.home !== current()?.home) return;
    return workspace.textDocuments.find(
      (doc) => doc.isDirty && source(doc) === draft.kind,
    );
  }

  function beforeWrite(draft: Draft) {
    const file = competing(draft);
    if (!file) return;
    const remote = current();
    throw Object.assign(
      new CodedError(
        "linked_file_dirty",
        t(
          "Home Assistant rewrites all of {0}, which has unsaved edits in a linked folder. Save or revert those edits first, then try again. Home Assistant has not written this change.",
          managedFile(draft.kind) ?? file.fileName,
        ),
      ),
      {
        async review() {
          if (
            remote === current() &&
            file.isDirty &&
            source(file) === draft.kind
          )
            await window.showTextDocument(file, { preview: false });
        },
      },
    );
  }

  function refresh() {
    const doc = window.activeTextEditor?.document;
    const remote = current();
    if (!doc || !remote) return status.hide();
    const draft = files.lookup(doc.uri);
    if (draft && competing(draft)) {
      const warning = t("Unsaved {0}", managedFile(draft.kind) ?? draft.kind);
      status.text = "$(warning) " + warning;
      status.tooltip = t(
        "Review the linked file. Save or revert its edits before publishing this draft to Home Assistant.",
      );
      status.accessibilityInformation = accessible(warning, status.tooltip);
      status.command = "spook.reviewLinkedFile";
      return status.show();
    }
    const kind = source(doc);
    if (!kind) return status.hide();
    const edits = managedEdits(
      remote.home,
      kind,
      workspace.textDocuments.flatMap((open) => {
        const draft =
          !open.isClosed &&
          open.uri.scheme === "spook" &&
          files.lookup(open.uri);
        return draft ? [{ draft, dirty: open.isDirty }] : [];
      }),
    );
    if (!edits.length) return status.hide();
    const warning =
      edits.length === 1
        ? t("Pending {0} edit", t(kind))
        : t("{0} pending {1} edits", edits.length, t(kind));
    const guidance = t(
      "Home Assistant rewrites this file when you publish a managed draft. Review local drafts before editing here.",
    );
    status.text = "$(warning) " + warning;
    status.tooltip = [guidance, ...firstOf(edits, 5)].join("\n");
    status.accessibilityInformation = accessible(warning, guidance);
    status.command = "spook.localDrafts";
    status.show();
  }

  context.subscriptions.push(
    status,
    commands.registerCommand("spook.reviewLinkedFile", async () => {
      const doc = window.activeTextEditor?.document;
      const draft = doc && files.lookup(doc.uri);
      const file = draft && competing(draft);
      if (file) await window.showTextDocument(file, { preview: false });
    }),
    window.onDidChangeActiveTextEditor(refresh),
    workspace.onDidChangeWorkspaceFolders(refresh),
    workspace.onDidOpenTextDocument(refresh),
    workspace.onDidCloseTextDocument(refresh),
    workspace.onDidSaveTextDocument(refresh),
    workspace.onDidChangeTextDocument(({ document }) => {
      if (document.uri.scheme === "spook" || source(document)) refresh();
    }),
    files.onDraftChange(refresh),
  );
  return { beforeWrite, refresh };
}
