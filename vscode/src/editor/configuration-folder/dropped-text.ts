import { Range, type TextDocument, workspace, WorkspaceEdit } from "vscode";

import { isBelow, nameOf } from "./listings.ts";

// Right before VS Code deletes a file, or puts another one over it, it stops
// calling the text in its editor unsaved. The question it asked was about the
// file, and says nothing about that text. This remembers which text it was.
export function droppedText() {
  const texts = new Map<string, { doc: TextDocument; version: number }>();
  const at = (path: string) =>
    [...texts].filter(([file]) => file === path || isBelow(file, path));

  return {
    // VS Code says what it is about to do while the text is still unsaved.
    announced(path: string, unsaved: Map<string, TextDocument>) {
      for (const [file] of at(path)) texts.delete(file);
      for (const [file, doc] of unsaved)
        texts.set(file, { doc, version: doc.version });
    },

    saved: (path: string) => void texts.delete(path),

    // Makes the text unsaved again, and says at once of which files it is.
    takeBack(path: string) {
      const unsaved: { file: string; again: Promise<void> }[] = [];
      for (const [file, { doc, version }] of at(path)) {
        texts.delete(file);
        if (doc.isClosed || doc.version !== version) continue;
        // Nothing of an empty text can get lost.
        if (!doc.getText()) continue;
        unsaved.push({ file, again: touch(doc).catch(() => undefined) });
      }
      return unsaved;
    },
  };
}

// Puts one letter in the place of itself. VS Code leaves out an edit that
// changes nothing, but not one with a label. It also refuses the edit when the
// person typed in the meantime, and then the text is unsaved already.
async function touch(doc: TextDocument) {
  if (doc.isDirty) return;
  const { range, text } = firstLetter(doc);

  const same = new WorkspaceEdit();
  same.replace(doc.uri, range, text, {
    label: nameOf(doc.uri.path),
    needsConfirmation: false,
  });
  await workspace.applyEdit(same);
}

function firstLetter(doc: TextDocument) {
  for (let line = 0; line < doc.lineCount; line++) {
    const [text] = doc.lineAt(line).text;
    if (text) return { range: new Range(line, 0, line, text.length), text };
  }

  // Only empty lines, so the end of the first one.
  return { range: new Range(0, 0, 1, 0), text: "\n" };
}
