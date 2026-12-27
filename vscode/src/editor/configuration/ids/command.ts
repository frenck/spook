import { commands, type TextDocument, window } from "vscode";

import { t } from "../../../i18n.ts";
import { rangeOf } from "../../yaml/ranges.ts";
import type { ConfigurationProjects } from "../workspace.ts";
import { newId } from "./new-id.ts";
import { idPlaces } from "./places.ts";

// Home Assistant gives what is made there an ID itself, so in a draft nothing
// takes one.
const draft = "draft";

export function registerIdCommand(projects: ConfigurationProjects) {
  async function areaOf(doc: TextDocument) {
    if (doc.uri.scheme === "spook") return draft;
    const source = await projects.get(doc);
    return source?.data.area(source.path);
  }

  return commands.registerCommand("spook.generateId", async () => {
    const editor = window.activeTextEditor;
    if (!editor) return;
    const { document: doc } = editor;
    const { version } = doc;
    const area = await areaOf(doc);
    if (window.activeTextEditor !== editor || doc.version !== version) return;

    const spans = editor.selections.map(({ start, end }) => ({
      start: doc.offsetAt(start),
      end: doc.offsetAt(end),
    }));
    const edits = idPlaces(doc, spans, area, newId).map(({ edit }) => edit);
    if (!edits.length) {
      void window.showInformationMessage(
        t(
          "A new ID does not belong here. Place the cursor on an empty ID, or on a line of something that has none yet.",
        ),
      );
      return;
    }

    const isInserted = await editor.edit((builder) => {
      for (const edit of edits) {
        const range = rangeOf(doc, edit);
        // Only an insert takes the cursor along to the end of the ID.
        if (range.isEmpty) builder.insert(range.start, edit.text);
        else builder.replace(range, edit.text);
      }
    });
    if (!isInserted) {
      void window.showWarningMessage(t("The editor could not insert the ID."));
      return;
    }
    // The start of a long automation can be out of sight.
    const [first, ...others] = edits;
    if (!others.length) editor.revealRange(rangeOf(doc, first));
  });
}
