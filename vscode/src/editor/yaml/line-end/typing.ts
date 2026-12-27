import { type TextDocument, workspace } from "vscode";

import type { ResolveSource } from "../../completion/source.ts";
import { isJinjaFile } from "../../templates/source.ts";
import {
  comparesNumber,
  numberComparisons,
} from "../../templates/writing/numbers.ts";
import type { Edit } from "../spans.ts";
import type { EnterHelp } from "../typing/after-enter.ts";
import type { Change, OwnChanges } from "../typing/own-changes.ts";
import {
  clockDurations,
  mayChange,
  quotedStates,
  WrittenQuotes,
} from "./values.ts";

// Write what Home Assistant expects once a line is done. Doing it any earlier
// would get in the way of the person typing.
export function finishesLines(resolve: ResolveSource, own: OwnChanges) {
  const written = new WeakMap<TextDocument, WrittenQuotes>();

  const listener = workspace.onDidChangeTextDocument((event) =>
    written.get(event.document)?.follow(event.contentChanges),
  );

  const help: EnterHelp = ({ editor, doc, line }) => {
    const { text } = doc.lineAt(line);
    const settings = workspace.getConfiguration("spook.typing", doc.uri);
    // Quotes and durations are about YAML.
    const values = !isJinjaFile(doc.uri.path) && mayChange(text);
    const fix = values && settings.get("fixValues", true);
    const compare = comparesNumber(text) && settings.get("addFloat", false);
    if (!fix && !compare) return;

    return async (): Promise<Change | undefined> => {
      const end = doc.offsetAt(doc.lineAt(line).range.end);
      const source = await resolve(doc, end);
      if (!source?.current() || editor.selection.active.line === line) return;

      const quotes = written.get(doc) ?? new WrittenQuotes();
      written.set(doc, quotes);
      const span = {
        start: doc.offsetAt(doc.lineAt(line).range.start) - source.start,
        end: end - source.start,
      };
      const placed = <T extends Pick<Edit, "start" | "end">>(edit: T): T => ({
        ...edit,
        start: source.start + edit.start,
        end: source.start + edit.end,
      });
      const wanted = (edits: Edit[]) =>
        edits.map(placed).filter((edit) => !own.undone(doc, edit));

      const quoted = wanted(
        fix
          ? quotedStates(source, span, (value) => quotes.has(placed(value)))
          : [],
      );
      const added = quoted.filter(({ text }) => text.startsWith('"'));
      const clocks = wanted(fix ? clockDurations(source, span) : []);
      const floats = wanted(compare ? numberComparisons(source, span) : []);
      const edits = [...quoted, ...clocks, ...floats];
      if (!edits.length) return;

      quotes.expect(added);
      return {
        help: added.length
          ? "quotes"
          : quoted.length
            ? "ownType"
            : clocks.length
              ? "duration"
              : "float",
        edits,
      };
    };
  };
  return {
    help,
    dispose() {
      listener.dispose();
    },
  };
}
