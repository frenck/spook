import { commands, window, workspace, type TextDocument } from "vscode";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { HomeData } from "../home/home-data.ts";
import { requireSpook } from "../too-old.ts";
import { reportError } from "../workspace/document-commands.ts";
import { registerTryPanel } from "./panel.ts";
import { subjectAt, type Editor } from "./subject.ts";

// The question about the automation or script somebody is in, or whose alias
// they point at.
export function registerTry(
  current: () => Remote | undefined,
  data: () => HomeData | undefined,
  editor: Editor,
) {
  const panel = registerTryPanel(current, data);

  // A menu gives the file it is about, and only the editor knows the cursor. A
  // hover follows the pointer, so it says the place too.
  function place(uri: unknown, offset: unknown) {
    if (typeof uri === "string" && typeof offset === "number") {
      const doc = workspace.textDocuments.find(
        (doc) => doc.uri.toString() === uri,
      );
      return doc && { doc, offset };
    }
    const active = window.activeTextEditor;
    return (
      active && {
        doc: active.document,
        offset: active.document.offsetAt(active.selection.active),
      }
    );
  }

  async function ask(at?: { doc: TextDocument; offset: number }) {
    const remote = current();
    if (!remote) throw new Error(t("Connect to Home Assistant first."));
    requireSpook(remote, "editor.dry_run", "tryNow");
    if (!at) throw new Error(t("Open an automation or script first."));
    const subject = await subjectAt(remote, at.doc, at.offset, editor);
    panel.ask(remote, subject);
  }

  const command = commands.registerCommand(
    "spook.tryNow",
    async (uri?: unknown, offset?: unknown) => {
      try {
        await ask(place(uri, offset));
      } catch (error) {
        await reportError(error);
      }
    },
  );
  return {
    changeHome: panel.changeHome,
    dispose() {
      command.dispose();
      panel.dispose();
    },
  };
}
