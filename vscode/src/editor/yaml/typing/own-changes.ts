import {
  Range,
  SnippetString,
  TextDocumentChangeReason,
  window,
  workspace,
  type Memento,
  type TextDocument,
  type TextEditor,
} from "vscode";
import { t } from "../../../i18n.ts";

export type Span = { start: number; end: number };
export type Edit = Span & { text: string };

// Every kind of help while typing, and what to say the first time.
const messages = {
  quotes: () => t("Spook added quotes. States are text."),
  ownType: () =>
    t("Spook removed its quotes. An attribute keeps its own type."),
  duration: () => t("Spook wrote the duration as hours, minutes and seconds."),
  float: () =>
    t("Spook added float. States are text, and this compares numbers."),
  template: () =>
    t("Spook gave the template its own line. It needs no quotes there."),
  text: () => t("Spook started the text on its own line."),
  list: () => t("Spook started the list on its own line."),
  comma: () => t("Spook made this a list, ready for the next item."),
  nextItem: () =>
    t("Spook started the next item. Press Enter again to end the list."),
  listEnd: () => t("Spook ended the list. Its last item was empty."),
  dash: () => t("Spook lined up the dash with its list."),
  closingTag: () => t("Spook added the tag that closes the block."),
  paste: () => t("Spook fitted the pasted YAML in here."),
};
export type Help = keyof typeof messages;

export type Change = {
  // Without it, the change is a part of the key somebody pressed.
  help?: Help;
  edits: Edit[];
  // A range that gets text on both sides of the cursor.
  around?: Span & { before: string; after: string };
  // What to leave alone once the change is undone, when that is more than the
  // places of its edits.
  spot?: Span;
};

type Undoable = { before: string; spots: Span[] };
type Page = { changes: Undoable[]; undone: Span[] };
type Typed = { rangeOffset: number; rangeLength: number; text: string };

const remembered = 10;
const saidKey = "spook.typing.explained";

// Where a spot is after an edit elsewhere, or nothing once somebody edits it.
// Enter or a space next to it leaves the spot as it is.
function follow(spot: Span, changes: readonly Typed[]): Span | undefined {
  let shift = 0;
  for (const { rangeOffset, rangeLength, text } of changes) {
    const end = rangeOffset + rangeLength;
    if (end < spot.start || rangeOffset > spot.end) {
      if (end < spot.start) shift += text.length - rangeLength;
      continue;
    }
    const beside = end === spot.start || rangeOffset === spot.end;
    if (!beside || text.trim()) return;
    if (rangeOffset < spot.end) shift += text.length - rangeLength;
  }
  return shift ? { start: spot.start + shift, end: spot.end + shift } : spot;
}

// Everything Spook changes while somebody types or pastes goes through here.
// One undo takes it away, and then Spook stays away from that spot.
export function ownChanges(state: Pick<Memento, "get" | "update">) {
  const pages = new WeakMap<TextDocument, Page>();
  // A paste Spook prepared. VS Code decides whether it happens.
  let offered: { doc: TextDocument; edit: Edit; before: string } | undefined;

  function pageOf(doc: TextDocument) {
    const page = pages.get(doc) ?? { changes: [], undone: [] };
    pages.set(doc, page);
    return page;
  }

  function remember(doc: TextDocument, before: string, spots: Span[]) {
    const { changes } = pageOf(doc);
    changes.push({ before, spots });
    if (changes.length > remembered) changes.shift();
  }

  // Say it once for each kind of help, in whatever window comes first.
  function explain(helps: Help[]) {
    const said = state.get<Help[]>(saidKey, []);
    const help = helps.find((help) => !said.includes(help));
    if (!help) return;
    window.setStatusBarMessage(messages[help](), 10_000);
    void state.update(saidKey, [...said, help]);
  }

  const listener = workspace.onDidChangeTextDocument((event) => {
    const { document: doc, contentChanges, reason } = event;
    if (!contentChanges.length) return;

    const page = pages.get(doc);
    if (page) {
      page.undone = page.undone.flatMap(
        (spot) => follow(spot, contentChanges) ?? [],
      );
      if (reason === TextDocumentChangeReason.Undo) {
        const text = doc.getText();
        for (const { before, spots } of page.changes)
          if (before === text) page.undone.push(...spots);
      }
    }

    if (offered?.doc !== doc) return;
    const { edit, before } = offered;
    offered = undefined;
    const written = contentChanges.some(
      ({ text }) => text.replaceAll("\r\n", "\n") === edit.text,
    );
    if (!written || reason !== undefined) return;
    remember(doc, before, [edit]);
    explain(["paste"]);
  });

  return {
    dispose: () => listener.dispose(),

    // Somebody undid a change here, and did not touch it since.
    undone(doc: TextDocument, { start, end }: Span) {
      return !!pages
        .get(doc)
        ?.undone.some((spot) => spot.start === start && spot.end === end);
    },

    offerPaste(doc: TextDocument, edit: Edit) {
      offered = { doc, edit, before: doc.getText() };
    },

    // Make these changes in one step of undo. VS Code refuses when somebody
    // typed on meanwhile.
    async apply(editor: TextEditor, changes: Change[]) {
      const { document: doc } = editor;
      const before = doc.getText();
      const range = ({ start, end }: Span) =>
        new Range(doc.positionAt(start), doc.positionAt(end));
      const helps = changes.flatMap(({ help }) => help ?? []);
      const edits = changes.flatMap(({ edits }) => edits);
      const around = changes.find((change) => change.around)?.around;
      const place = around && range(around);

      if (edits.length) {
        const applied = await editor.edit(
          (builder) => {
            for (const edit of edits)
              // Text that goes in at the cursor pushes the cursor along.
              if (edit.start === edit.end)
                builder.insert(doc.positionAt(edit.start), edit.text);
              else if (edit.text) builder.replace(range(edit), edit.text);
              else builder.delete(range(edit));
          },
          {
            undoStopBefore: !!helps.length,
            undoStopAfter: !!helps.length && !around,
          },
        );
        if (!applied) return false;
      }
      if (around && place) {
        const snippet = new SnippetString()
          .appendText(around.before)
          .appendTabstop(0)
          .appendText(around.after);
        const applied = await editor.insertSnippet(snippet, place, {
          undoStopBefore: !edits.length,
          undoStopAfter: true,
          keepWhitespace: true,
        });
        if (!applied) return false;
      }
      if (!helps.length) return true;

      const spots = changes.flatMap(({ help, spot, edits }) =>
        help ? (spot ?? edits) : [],
      );
      remember(doc, before, spots);
      explain(helps);
      return true;
    },
  };
}

export type OwnChanges = ReturnType<typeof ownChanges>;
