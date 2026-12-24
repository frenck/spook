import {
  CodeAction,
  CodeActionKind,
  commands,
  Disposable,
  Hover,
  languages,
  MarkdownString,
  Range,
  window,
  workspace,
  type TextDocument,
  type Uri,
} from "vscode";
import { t } from "../../i18n.ts";
import type { Draft } from "../drafts/draft.ts";
import { isDocOfLink } from "../hover/linked-doc.ts";
import { keepNotes, leftAlone, offersIn } from "./keep-notes.ts";
import { noteCode } from "./losses.ts";
import type { NoteOffer } from "./notes.ts";

const keepAsNote = "spook.keepAsNote";

type Lookup = (uri: Uri) => Draft | undefined;

function title({ place }: NoteOffer) {
  return place.key === "note" ? t("Keep as Note") : t("Keep as Description");
}

function rangeOf(doc: TextDocument, { start, end }: NoteOffer) {
  return new Range(doc.positionAt(start), doc.positionAt(end));
}

// The lightbulb and the hover on a comment that has a place to go. They work
// without the text behind the line too, for who switched that off.
export function registerNotes(lookup: Lookup): Disposable {
  function offered(doc: TextDocument, range: Range) {
    const draft = lookup(doc.uri);
    if (!draft) return [];
    return offersIn(doc, draft.kind).filter(
      (offer) =>
        rangeOf(doc, offer).intersection(range) && !leftAlone(doc, offer),
    );
  }

  const selector = { scheme: "spook" };
  return Disposable.from(
    languages.registerCodeActionsProvider(
      selector,
      {
        provideCodeActions(doc, range, { diagnostics, only }) {
          if (only && !only.intersects(CodeActionKind.QuickFix)) return;
          return offered(doc, range).map((offer) => {
            const action = new CodeAction(
              title(offer),
              CodeActionKind.QuickFix,
            );
            action.isPreferred = true;
            action.diagnostics = diagnostics.filter(
              ({ code, range }) =>
                code === noteCode &&
                range.intersection(rangeOf(doc, offer)) !== undefined,
            );
            action.command = {
              command: keepAsNote,
              title: title(offer),
              arguments: place(doc, offer),
            };
            return action;
          });
        },
      },
      { providedCodeActionKinds: [CodeActionKind.QuickFix] },
    ),
    languages.registerHoverProvider(selector, {
      provideHover(doc, position) {
        const [offer] = offered(doc, new Range(position, position));
        if (!offer) return;
        const args = encodeURIComponent(JSON.stringify(place(doc, offer)));
        const content = new MarkdownString("$(note) [", true)
          .appendText(title(offer))
          .appendMarkdown(`](command:${keepAsNote}?${args})  \n`)
          .appendText(
            offer.place.key === "note"
              ? t(
                  "Moves this text to the note of the item it is about. Home Assistant keeps a note, and does nothing with it while running.",
                )
              : t(
                  "Moves this text to the description, which Home Assistant keeps.",
                ),
          );
        content.isTrusted = { enabledCommands: [keepAsNote] };
        return new Hover(content, rangeOf(doc, offer));
      },
    }),
    commands.registerCommand(
      keepAsNote,
      async (uri: unknown, version: unknown, start: unknown) => {
        const doc = workspace.textDocuments.find((doc) =>
          isDocOfLink(uri, doc),
        );
        const draft = doc && lookup(doc.uri);
        // An edit moves things around, so an older offer no longer counts.
        if (!draft || doc.version !== version) return;
        const offer = offersIn(doc, draft.kind).find(
          (offer) => offer.start === start,
        );
        if (offer && !(await keepNotes(doc, [offer])))
          void window.showWarningMessage(
            t("Could not move this comment. Nothing changed."),
          );
      },
    ),
  );
}

function place(doc: TextDocument, { start }: NoteOffer) {
  return [doc.uri.toString(), doc.version, start];
}
