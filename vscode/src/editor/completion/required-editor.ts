import { commands, Range, SnippetString, window } from "vscode";

import { completeInputsCommand } from "./required-command.ts";
import { inputsAfterChoice } from "./required-inputs.ts";
import type { ResolveSource } from "./source.ts";

// Runs after accepting a suggestion. A suggestion cannot carry these inputs
// itself: that needs the schema of every action in the list.
export function registerRequiredInputs(resolve: ResolveSource) {
  return commands.registerCommand(completeInputsCommand, async () => {
    const editor = window.activeTextEditor;
    if (!editor || editor.selections.length !== 1 || !editor.selection.isEmpty)
      return;
    const { document: doc, selection } = editor;
    const version = doc.version;
    // No text should appear below for a person who types on in the meantime.
    const current = () =>
      window.activeTextEditor === editor &&
      doc.version === version &&
      editor.selections.length === 1 &&
      editor.selection.isEqual(selection);

    const cursor = doc.offsetAt(selection.active);
    const source = await resolve(doc, cursor);
    if (!source || !current()) return;
    const inputs = await inputsAfterChoice(source, cursor - source.start).catch(
      () => undefined,
    );
    if (!inputs || !current() || !source.current()) return;

    const at = doc.positionAt(source.start + inputs.start);
    const inserted = await editor.insertSnippet(
      new SnippetString(inputs.snippet),
      new Range(at, at),
      { undoStopBefore: true, undoStopAfter: true, keepWhitespace: true },
    );
    if (inserted && inputs.suggest)
      await commands.executeCommand("editor.action.triggerSuggest");
  });
}
