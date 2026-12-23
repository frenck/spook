import { Range, SnippetString, window, workspace } from "vscode";
import type { ResolveSource } from "../../completion/source.ts";
import { finishedLine, hasUnsavedText } from "../../yaml/line-end/typing.ts";
import { closingTag, startsBlock } from "./closing.ts";

// Enter behind {% if … %} writes the {% endif %} as well, with the cursor in
// between.
export function registerClosingTags(resolve: ResolveSource) {
  return workspace.onDidChangeTextDocument(async (event) => {
    const { document: doc } = event;
    const editor = window.activeTextEditor;
    if (editor?.document !== doc || editor.selections.length !== 1) return;
    const line = finishedLine(event);
    if (line === undefined || !startsBlock(doc.lineAt(line).text)) return;
    if (
      !workspace
        .getConfiguration("spook.templates", doc.uri)
        .get("closeBlocks", true)
    )
      return;
    if (!(await hasUnsavedText(doc))) return;

    // Someone typing on makes the edit out of date. Look again when it does.
    for (let attempt = 0; attempt < 10; attempt++) {
      const { version } = doc;
      const end = doc.offsetAt(doc.lineAt(line).range.end);
      const source = await resolve(doc, end);
      if (window.activeTextEditor !== editor || doc.isClosed) return;
      if (doc.version !== version) continue;
      if (!source?.current() || editor.selection.active.line !== line + 1)
        return;
      const tag = closingTag(source, end - source.start);
      if (!tag) return;

      // Keep what was typed on the new line in the meantime.
      const next = doc.lineAt(line + 1);
      const indent = /^ */.exec(doc.lineAt(line).text)![0];
      const snippet = new SnippetString()
        .appendText(indent + "  " + next.text.trimStart())
        .appendTabstop(0)
        .appendText("\n" + indent + tag);
      const range = new Range(next.range.start, next.range.end);
      if (
        await editor.insertSnippet(snippet, range, {
          undoStopBefore: true,
          undoStopAfter: true,
          keepWhitespace: true,
        })
      )
        return;
    }
  });
}
