import {
  Range,
  TextDocumentChangeReason,
  window,
  workspace,
  type TextDocument,
  type TextDocumentChangeEvent,
} from "vscode";
import type { ResolveSource } from "../../completion/source.ts";
import { isJinjaFile } from "../../templates/source.ts";
import {
  comparesNumber,
  numberComparisons,
} from "../../templates/writing/numbers.ts";
import {
  clockDurations,
  mayChange,
  quotedStates,
  WrittenQuotes,
  type Edit,
} from "./values.ts";

// The line someone just finished with Enter. Enter halfway a line splits it,
// and then neither half is finished.
export function finishedLine({
  document: doc,
  contentChanges,
  reason,
}: TextDocumentChangeEvent) {
  // Undo has to be able to take the change away for good.
  if (
    reason === TextDocumentChangeReason.Undo ||
    reason === TextDocumentChangeReason.Redo ||
    contentChanges.length !== 1
  )
    return;
  const [{ text, range }] = contentChanges;
  if (!/^\r?\n[ \t]*$/.test(text)) return;

  const { line } = range.start;
  if (doc.lineAt(line + 1).text.trim()) return;
  return line;
}

// Reverting a file, or reading it again after it changed on disk, can look like
// Enter at the end of it. Only typing leaves something to save. VS Code can tell
// that a moment later than the change.
export async function hasUnsavedText(doc: TextDocument) {
  if (!doc.isDirty) await new Promise((resolve) => setTimeout(resolve));
  return doc.isDirty;
}

// Write what Home Assistant expects once a line is done. Doing it any earlier
// would get in the way of someone still typing.
export function registerLineEnds(resolve: ResolveSource) {
  const written = new WeakMap<TextDocument, WrittenQuotes>();

  return workspace.onDidChangeTextDocument(async (event) => {
    const { document: doc } = event;
    written.get(doc)?.follow(event.contentChanges);

    const editor = window.activeTextEditor;
    if (editor?.document !== doc || editor.selections.length !== 1) return;
    const line = finishedLine(event);
    if (line === undefined) return;

    const { text } = doc.lineAt(line);
    const settings = workspace.getConfiguration("spook.typing", doc.uri);
    // Quotes and durations are about YAML.
    const values = !isJinjaFile(doc.uri.path) && mayChange(text);
    const fix = values && settings.get("fixValues", true);
    const compare = comparesNumber(text) && settings.get("addFloat", false);
    if (!fix && !compare) return;
    if (!(await hasUnsavedText(doc))) return;

    const quotes = written.get(doc) ?? new WrittenQuotes();
    written.set(doc, quotes);

    // Someone typing on makes the edit out of date. Look again when it does.
    for (let attempt = 0; attempt < 10; attempt++) {
      const { version } = doc;
      const end = doc.offsetAt(doc.lineAt(line).range.end);
      const source = await resolve(doc, end);
      if (window.activeTextEditor !== editor || doc.isClosed) return;
      if (doc.version !== version) continue;
      if (!source?.current() || editor.selection.active.line === line) return;

      const span = {
        start: doc.offsetAt(doc.lineAt(line).range.start) - source.start,
        end: end - source.start,
      };
      const shifted = ({ start, end }: Pick<Edit, "start" | "end">) => ({
        start: source.start + start,
        end: source.start + end,
      });
      const quoted = fix
        ? quotedStates(source, span, (value) => quotes.has(shifted(value)))
        : [];
      const edits = [
        ...quoted,
        ...(fix ? clockDurations(source, span) : []),
        ...(compare ? numberComparisons(source, span) : []),
      ];
      if (!edits.length) return;

      quotes.expect(
        quoted
          .filter(({ text }) => text.startsWith('"'))
          .map((edit) => ({ ...shifted(edit), text: edit.text })),
      );

      const applied = await editor.edit((builder) => {
        for (const edit of edits)
          builder.replace(
            new Range(
              doc.positionAt(source.start + edit.start),
              doc.positionAt(source.start + edit.end),
            ),
            edit.text,
          );
      });
      quotes.expect([]);
      if (applied) return;
    }
  });
}
