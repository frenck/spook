import { workspace } from "vscode";

import type { ResolveSource } from "../../completion/source.ts";
import type { EnterHelp } from "../../yaml/typing/after-enter.ts";
import type { OwnChanges } from "../../yaml/typing/own-changes.ts";
import { closingTag, startsBlock } from "./closing.ts";

// Enter behind {% if … %} writes the {% endif %} as well, with the cursor in
// between.
export function closesBlocks(
  resolve: ResolveSource,
  own: OwnChanges,
): EnterHelp {
  return ({ editor, doc, line }) => {
    if (
      !startsBlock(doc.lineAt(line).text) ||
      !workspace.getConfiguration("spook.typing", doc.uri).get("newLines", true)
    )
      return;

    return async () => {
      const { range, text } = doc.lineAt(line);
      const spot = {
        start: doc.offsetAt(range.start),
        end: doc.offsetAt(range.end),
      };
      const source = await resolve(doc, spot.end);
      if (
        !source?.current() ||
        editor.selection.active.line !== line + 1 ||
        own.undone(doc, spot)
      )
        return;
      const tag = closingTag(source, spot.end - source.start);
      if (!tag) return;

      // Keep what was typed on the new line in the meantime.
      const next = doc.lineAt(line + 1);
      const indent = text.slice(0, text.search(/[^ ]|$/));
      return {
        help: "closingTag",
        edits: [],
        around: {
          start: doc.offsetAt(next.range.start),
          end: doc.offsetAt(next.range.end),
          before: indent + "  " + next.text.trimStart(),
          after: "\n" + indent + tag,
        },
        spot,
      };
    };
  };
}
