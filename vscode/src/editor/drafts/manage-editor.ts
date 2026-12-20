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
          "The connection or draft changed. Operation cancelled.",
        );
      if (doc.isDirty || draft.snapshot || doc.getText() !== draft.text)
        throw new Error(
          `Save or reload your local draft before you ${action} this ${draft.kind}.`,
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
        title: `Rename ${draft.kind} · ${homeHost(remote.home)}`,
        prompt: `Change the name in Home Assistant. ${draft.ref.id} stays the same.`,
        value: name,
        validateInput: (value) =>
          value.trim() && !/\p{Cc}/u.test(value)
            ? undefined
            : "Enter a name on one line.",
      })
    )?.trim();
    if (!title || title === name) return;
    check();
    if (draft.kind === "dashboard") {
      await renameDashboard(remote, draft, title);
      window.setStatusBarMessage(
        `$(check) Renamed dashboard to ${title}`,
        3500,
      );
      return;
    }
    const before = doc.getText();
    const edit = renameAlias(before, title);
    const changes = new WorkspaceEdit();
    changes.replace(
      doc.uri,
      new Range(doc.positionAt(edit.start), doc.positionAt(edit.end)),
      edit.text,
    );
    if (!(await workspace.applyEdit(changes)))
      throw new Error("Could not change the alias.");
    const expected =
      before.slice(0, edit.start) + edit.text + before.slice(edit.end);
    if (current() !== remote)
      throw new Error("Connection changed. The new name is still local.");
    await save(doc, draft, expected);
  }

  async function remove(doc: TextDocument, draft: Draft) {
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
      `Delete “${name}” from ${remote.name}?`,
      {
        modal: true,
        detail: `${draft.ref.id} · ${confirmationAddress(remote.home)}\nThis permanently deletes the ${draft.kind} from Home Assistant.\n\n${impact?.detail ?? "Could not check references. Other items may stop working."}`,
      },
      "Delete",
      ...(impact?.result.hits.length ? ["Review References"] : []),
    );
    if (confirmed === "Review References" && impact) {
      check();
      await review(remote, impact.query, impact.result);
      return;
    }
    if (confirmed !== "Delete") return;
    check();
    const ref = { ...draft.ref };
    beforeWrite?.(draft);
    const result = await deleteDocument(remote, draft);
    if (result?.deleted !== true)
      throw new Error(
        `Could not confirm deletion of ${ref.id}. Refresh the Explorer before trying again.`,
      );
    // A runtime reload failure does not undo the deletion in storage.
    try {
      await unpin(remote.home, ref);
    } catch {
      void window.showWarningMessage(
        `Deleted ${ref.id}, but could not remove its local pin.`,
      );
    }
    if (!result.loaded)
      void window.showWarningMessage(
        `Deleted ${ref.id}, but Home Assistant could not confirm the runtime change. Check its logs.`,
      );
    else window.setStatusBarMessage(`$(check) Deleted ${ref.id}`, 3500);
    if (doc.isClosed) return;
    if (doc.version !== version || doc.isDirty || draft.snapshot) {
      void window.showWarningMessage(
        "Deleted in Home Assistant. Duplicate the draft to keep your newer edits.",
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
