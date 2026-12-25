import { Range, type TextDocument, ViewColumn, window } from "vscode";

import { t } from "../../../i18n.ts";
import type { DocumentRef } from "../../drafts/draft.ts";
import { evidenceRanges } from "./evidence.ts";
import type { Focus } from "./relationships.ts";

export async function revealEvidence(
  doc: TextDocument,
  owner: DocumentRef,
  target: Focus,
  current: () => boolean,
  direct = false,
  scriptAction?: string | null,
) {
  const text = doc.getText();
  const ranges = evidenceRanges(owner.kind, text, target, scriptAction);
  const version = doc.version;
  let match = ranges[0];
  if (!direct && ranges.length > 1) {
    const picked = await window.showQuickPick(
      ranges.map((range) => {
        const { line, character } = doc.positionAt(range.start);
        return {
          label: t("Line {0}, column {1}", line + 1, character + 1),
          description: text.slice(range.start, range.end),
          range,
        };
      }),
      { title: t("Show reference in {0}", owner.id) },
    );
    if (!picked) return;
    match = picked.range;
  }
  if (!current() || doc.isClosed || doc.version !== version) return;
  await window.showTextDocument(doc, {
    viewColumn: ViewColumn.One,
    preview: false,
    selection:
      match &&
      new Range(doc.positionAt(match.start), doc.positionAt(match.end)),
  });
  if (!match && current())
    void window.showInformationMessage(
      t(
        "X-ray found a relationship in the saved home, but this YAML has no matching literal reference.",
      ),
    );
}
