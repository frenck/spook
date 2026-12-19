import { Range, ViewColumn, window, type TextDocument } from "vscode";
import type { DocumentRef } from "../../drafts/draft.ts";
import { evidenceRanges } from "./evidence.ts";
import type { Focus } from "./relationships.ts";

export async function revealEvidence(
  doc: TextDocument,
  owner: DocumentRef,
  target: Focus,
  current: () => boolean,
) {
  const ranges = evidenceRanges(owner.kind, doc.getText(), target);
  const version = doc.version;
  let match = ranges[0];
  if (ranges.length > 1) {
    const picked = await window.showQuickPick(
      ranges.map((range) => {
        const { line, character } = doc.positionAt(range.start);
        return {
          label: `Line ${line + 1}, column ${character + 1}`,
          description: target.id,
          range,
        };
      }),
      { title: "Show reference in " + owner.id },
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
      "X-ray found a relationship in the saved home, but this YAML has no matching literal reference.",
    );
}
