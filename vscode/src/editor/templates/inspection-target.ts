import { type TextEditor, Uri } from "vscode";

import { mapping } from "../../protocol/values.ts";

// Palette commands use the current cursor, and so does the right-click menu,
// which passes the address of its file. Refactors carry only the source
// position so invoking an old action cannot send a different template.
export function matchesInspection(editor: TextEditor, guard: unknown) {
  if (guard === undefined) return true;
  const { document, selection } = editor;
  if (guard instanceof Uri) return guard.toString() === document.uri.toString();
  return (
    mapping(guard) &&
    guard.uri === document.uri.toString() &&
    guard.version === document.version &&
    guard.start === document.offsetAt(selection.start) &&
    guard.end === document.offsetAt(selection.end)
  );
}
