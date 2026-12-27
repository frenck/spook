import {
  type ExtensionContext,
  type TextDocument,
  type TextEditor,
  window,
  workspace,
} from "vscode";

import { setContext } from "../context-key.ts";
import { practiceScheme } from "../editor/practice/hallway.ts";

type Step = "opened" | "changed" | "saved";

// Tells the tour what really happened. VS Code remembers a finished step
// itself, so nothing is kept here after the window closes.
export function followTour(
  context: ExtensionContext,
  recognized: (doc: TextDocument) => Promise<boolean>,
) {
  const done = new Set<Step>();
  const opened = new WeakSet<TextDocument>();
  const changed = new WeakSet<TextDocument>();

  function finish(step: Step) {
    if (done.has(step)) return;
    done.add(step);
    void setContext("spook.tour." + step, true);
  }

  async function look(editor: TextEditor | undefined) {
    const doc = editor?.document;
    if (!doc || opened.has(doc) || done.has("saved")) return;
    // The tour is about a home. Practice never reaches one.
    if (doc.uri.scheme === practiceScheme) return;
    if (!(await recognized(doc))) return;
    opened.add(doc);
    finish("opened");
    if (doc.isDirty) edited(doc);
  }

  // Loading a newer version from the home changes the text too, but only an
  // edit leaves something to save.
  function edited(doc: TextDocument) {
    if (!doc.isDirty || !opened.has(doc)) return;
    changed.add(doc);
    finish("changed");
  }

  context.subscriptions.push(
    window.onDidChangeActiveTextEditor(look),
    workspace.onDidChangeTextDocument(({ document }) => edited(document)),
    workspace.onDidSaveTextDocument((doc) => {
      // Saving a draft by itself only keeps it here. See `published`.
      if (doc.uri.scheme !== "spook" && changed.has(doc)) finish("saved");
    }),
  );
  void look(window.activeTextEditor);

  return { published: () => finish("saved") };
}
