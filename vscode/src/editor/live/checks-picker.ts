import { commands, Selection, type TextEditor, window } from "vscode";

import { t } from "../../i18n.ts";
import { display } from "../explore/inspection/attributes.ts";
import type { LineMark } from "./live-marks.ts";
import type { About } from "./live-paint.ts";

// The marks of a document as a list, for who does not go by icons and hovers.
// It says how things were when it opened.
export async function pickCheck(
  editor: TextEditor,
  marks: LineMark[],
  { evidence, source }: About,
  // Whether these are still the checks of the document.
  current: () => boolean,
) {
  const doc = editor.document;
  const { version } = doc;
  const rows = marks
    .filter((mark) => mark.endLine < doc.lineCount)
    .sort((a, b) => a.line - b.line)
    .map((mark) => ({
      // Keep the verdict and its evidence together when detail is hidden.
      label: [
        t("Line {0} · {1}", mark.line + 1, display(mark.description, 300)),
        ...evidence(mark).map(({ label, value }) =>
          display(
            mark.earlier
              ? label + ": " + value
              : t("{0} currently reads {1}", label, value),
            300,
          ),
        ),
      ].join(" · "),
      detail:
        [mark.rule && display(mark.rule, 300), mark.icon && source(mark)]
          .filter(Boolean)
          .join(" ") || undefined,
      line: mark.line,
    }));
  if (!rows.length) {
    void window.showInformationMessage(
      t("No live trigger or condition checks to show here."),
    );
    return;
  }
  const selected = await window.showQuickPick(rows, {
    title: t("Live checks · Snapshot"),
    placeHolder: t("Choose a trigger or condition to go to its YAML"),
    matchOnDetail: true,
  });
  if (
    !selected ||
    window.activeTextEditor !== editor ||
    doc.isClosed ||
    doc.version !== version ||
    !current()
  )
    return;
  const target = doc.lineAt(selected.line).range;
  editor.selection = new Selection(target.start, target.end);
  editor.revealRange(target);

  // Without this, the focus stays in the view or status bar it started from.
  await commands.executeCommand("workbench.action.focusActiveEditorGroup");
}
