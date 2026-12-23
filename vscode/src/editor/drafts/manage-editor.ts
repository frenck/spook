import { t } from "../../i18n.ts";
import { confirmationAddress, homeHost } from "../../connection/home.ts";
import {
  Range,
  TabInputText,
  window,
  workspace,
  WorkspaceEdit,
  type TextDocument,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import { deletionImpact, type SearchResults } from "../search/home-search.ts";
import type { DocumentRef, Draft, EditorAPI } from "./draft.ts";
import {
  deleteDocument,
  renameAlias,
  renameDashboard,
  requireSaved,
  savedName,
} from "./manage.ts";

export type Removal = {
  remote: Remote;
  doc: TextDocument;
  draft: Draft;
  name: string;
  text: string;
  // Whether Home Assistant confirmed that it stopped using the item.
  loaded: boolean;
};

export function documentManagement(
  api: EditorAPI,
  current: () => Remote | undefined,
  save: (doc: TextDocument, draft: Draft, expected?: string) => Promise<void>,
  review: (
    remote: Remote,
    query: string,
    result: SearchResults,
  ) => Promise<void>,
  unpin: (home: string, ref: DocumentRef) => Promise<void>,
  // Hears what was deleted, so it can come back as a draft.
  deleted: (removal: Removal) => void,
  beforeWrite?: (draft: Draft) => void,
) {
  async function prepare(
    doc: TextDocument,
    draft: Draft,
    action: "rename" | "delete",
  ) {
    const remote = requireSaved(current(), draft, action);
    const version = doc.version;
    function check() {
      if (current() !== remote || doc.isClosed || doc.version !== version)
        throw new Error(
          t("The connection or draft changed. Operation cancelled."),
        );
      if (doc.isDirty || draft.snapshot || doc.getText() !== draft.text)
        throw new Error(
          t(
            "Save or reload your local draft before you {0} this {1}.",
            t(action),
            t(draft.kind),
          ),
        );
    }
    check();
    const name = await savedName(api, remote, draft);
    check();
    return { remote, name, check, version };
  }

  async function rename(doc: TextDocument, draft: Draft) {
    const { remote, name, check } = await prepare(doc, draft, "rename");
    const title = (
      await window.showInputBox({
        title: t("Rename {0} · {1}", t(draft.kind), homeHost(remote.home)),
        prompt: t(
          "Change the name in Home Assistant. {0} stays the same.",
          draft.ref.id,
        ),
        value: name,
        validateInput: (value) =>
          value.trim() && !/\p{Cc}/u.test(value)
            ? undefined
            : t("Enter a name on one line."),
      })
    )?.trim();
    if (!title || title === name) return;
    check();
    if (draft.kind === "dashboard") {
      await renameDashboard(remote, draft, title);
      window.setStatusBarMessage(
        "$(check) " + t("Renamed dashboard to {0}", title),
        3500,
      );
      return;
    }
    const before = doc.getText();
    const edit = renameAlias(
      before,
      title,
      draft.kind === "scene" ? "name" : "alias",
    );
    const changes = new WorkspaceEdit();
    changes.replace(
      doc.uri,
      new Range(doc.positionAt(edit.start), doc.positionAt(edit.end)),
      edit.text,
    );
    if (!(await workspace.applyEdit(changes)))
      throw new Error(t("Could not change the name."));
    const expected =
      before.slice(0, edit.start) + edit.text + before.slice(edit.end);
    if (current() !== remote)
      throw new Error(t("Connection changed. The new name is still local."));
    await save(doc, draft, expected);
  }

  async function remove(doc: TextDocument, draft: Draft): Promise<void> {
    const { remote, name, check, version } = await prepare(
      doc,
      draft,
      "delete",
    );
    const impact = await deletionImpact(remote, draft.ref, draft.key).catch(
      () => undefined,
    );
    check();
    const confirmed = await window.showWarningMessage(
      t("Delete “{0}” from {1}?", name, remote.name),
      {
        modal: true,
        detail: `${draft.ref.id} · ${confirmationAddress(remote.home)}\n${t("This permanently deletes the {0} from Home Assistant.", t(draft.kind))}\n\n${impact?.detail ?? t("Could not check references. Other items may stop working.")}`,
      },
      { title: t("Delete"), id: "delete" },
      ...(impact?.result.hits.length
        ? [{ title: t("Review References"), id: "review" }]
        : []),
      ...(impact ? [] : [{ title: t("Check Again"), id: "again" }]),
    );
    if (confirmed?.id === "again") return remove(doc, draft);
    if (confirmed?.id === "review" && impact) {
      check();
      await review(remote, impact.query, impact.result);
      return;
    }
    if (confirmed?.id !== "delete") return;
    check();
    const ref = { ...draft.ref };
    const { text } = draft;
    beforeWrite?.(draft);
    const result = await deleteDocument(remote, draft);
    if (result?.deleted !== true)
      throw new Error(
        t(
          "Could not confirm deletion of {0}. Refresh Home before trying again.",
          ref.id,
        ),
      );
    // A runtime reload failure does not undo the deletion in storage.
    try {
      await unpin(remote.home, ref);
    } catch {
      void window.showWarningMessage(
        t("Deleted {0}, but could not remove its local pin.", ref.id),
      );
    }
    deleted({ remote, doc, draft, name, text, loaded: result.loaded });
    if (doc.isClosed) return;
    if (doc.version !== version || doc.isDirty || draft.snapshot) {
      void window.showWarningMessage(
        t(
          "Deleted in Home Assistant. Duplicate the draft to keep your newer edits.",
        ),
      );
      return;
    }
    const tabs = window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter(
        (tab) =>
          tab.input instanceof TabInputText &&
          tab.input.uri.toString() === doc.uri.toString(),
      );
    if (tabs.length) await window.tabGroups.close(tabs, true);
  }
  return { rename, remove };
}
