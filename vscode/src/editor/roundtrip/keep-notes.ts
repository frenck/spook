import { Range, type TextDocument, workspace, WorkspaceEdit } from "vscode";

import { t } from "../../i18n.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import { noteCode } from "./losses.ts";
import { keepAsNotes, type NoteOffer, noteOffers } from "./notes.ts";

// The comments that became a note. One that is back was put back with undo, so
// its writer wants it where it is.
const kept = new WeakMap<TextDocument, Set<string>>();
const latest = new WeakMap<
  TextDocument,
  { version: number; kind: DocumentKind; offers: NoteOffer[] }
>();

export function offersIn(doc: TextDocument, kind: DocumentKind) {
  const known = latest.get(doc);
  if (known?.version === doc.version && known.kind === kind)
    return known.offers;
  const offers = noteOffers(doc.getText(), kind);
  latest.set(doc, { version: doc.version, kind, offers });
  return offers;
}

// The same words elsewhere are another comment.
function spot(doc: TextDocument, { comments, place }: NoteOffer) {
  const row = doc.lineAt(place.line).text.trim();
  return JSON.stringify([place.key, row, ...comments.map(({ text }) => text)]);
}

export function leftAlone(doc: TextDocument, offer: NoteOffer) {
  return !!kept.get(doc)?.has(spot(doc, offer));
}

export function noteProblems(doc: TextDocument, kind: DocumentKind) {
  return offersIn(doc, kind).map((offer) => ({
    start: offer.start,
    end: offer.end,
    message:
      offer.place.key === "note"
        ? t(
            "Home Assistant won’t keep this comment when you save. It does keep a note.",
          )
        : t(
            "Home Assistant won’t keep this comment when you save. It does keep a description.",
          ),
    code: noteCode,
    leftAlone: leftAlone(doc, offer),
  }));
}

// Moves these comments, which have to be from the text as it is now.
export async function keepNotes(doc: TextDocument, offers: NoteOffer[]) {
  // One edit, so one undo gives all of it back.
  const edit = new WorkspaceEdit();
  for (const { start, end, text } of keepAsNotes(doc.getText(), offers))
    edit.replace(
      doc.uri,
      new Range(doc.positionAt(start), doc.positionAt(end)),
      text,
    );
  const spots = offers.map((offer) => spot(doc, offer));
  if (!(await workspace.applyEdit(edit))) return false;

  kept.set(doc, new Set([...(kept.get(doc) ?? []), ...spots]));
  return true;
}
