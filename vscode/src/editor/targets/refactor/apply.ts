import { Range, type TextDocument, workspace, WorkspaceEdit } from "vscode";

import { t } from "../../../i18n.ts";
import type { DraftFiles } from "../../workspace/draft-files.ts";
import type { Proposal } from "./changes.ts";

export async function applyChanges(
  files: Proposal[],
  home: string,
  lookup: DraftFiles["lookup"],
  current: () => boolean,
  verify: () => Promise<boolean>,
) {
  const opened: { file: Proposal; doc: TextDocument; version: number }[] = [];
  const stale = t("A file or connection changed. Review replacements again.");
  const seen = new Set<string>();
  for (const file of files) {
    if (!current() || !file.current() || seen.has(file.uri.toString()))
      throw new Error(stale);
    seen.add(file.uri.toString());
    const doc = await workspace.openTextDocument(file.uri);
    opened.push({ file, doc, version: doc.version });
  }
  if (!current() || !(await verify()))
    throw new Error(
      t(
        "Could not verify the replacement on this home. Review replacements again.",
      ),
    );
  // Opening one document can invalidate a previously opened buffer. Recheck
  // every snapshot in the same turn that submits the single text-only edit.
  const edit = new WorkspaceEdit();
  for (const { file, doc, version } of opened) {
    if (
      !current() ||
      !file.current() ||
      doc.isClosed ||
      doc.version !== version ||
      doc.uri.toString() !== file.uri.toString() ||
      doc.getText() !== file.text
    )
      throw new Error(stale);
    if (file.managed) {
      const draft = lookup(doc.uri);
      if (
        !draft ||
        draft.home !== home ||
        draft.key !== file.managed.key ||
        draft.kind !== file.managed.ref.kind ||
        draft.accessIssue ||
        draft.busy ||
        draft.conflict
      )
        throw new Error(stale);
    }
    for (const change of file.changes) {
      edit.replace(
        doc.uri,
        new Range(doc.positionAt(change.start), doc.positionAt(change.end)),
        change.text,
      );
    }
  }
  if (!opened.length || !(await workspace.applyEdit(edit)))
    throw new Error(t("VS Code could not apply the reviewed changes."));
}
