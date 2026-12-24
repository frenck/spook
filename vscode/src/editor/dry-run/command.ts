import {
  commands,
  window,
  workspace,
  type TextDocument,
  type Uri,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { HomeData } from "../home/home-data.ts";
import { isDocOfLink } from "../hover/linked-doc.ts";
import { requireSpook } from "../too-old.ts";
import { reportError } from "../workspace/document-commands.ts";
import { registerTryPanel } from "./panel.ts";
import { subjectAt, suggestedSubject, type Editor } from "./subject.ts";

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
      const doc = workspace.textDocuments.find((doc) => isDocOfLink(uri, doc));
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

  function connected() {
    const remote = current();
    if (!remote) throw new Error(t("Connect to Home Assistant first."));
    requireSpook(remote, "editor.dry_run", "tryNow");
    return remote;
  }

  async function ask(at?: { doc: TextDocument; offset: number }) {
    const remote = connected();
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

  // Asked from the summary above a difference, about its new version. That is
  // the draft, or a change somebody suggested for it.
  async function compare(
    doc: TextDocument,
    suggested?: { uri: Uri; text: () => string | undefined },
  ) {
    const remote = connected();
    // Also tells whether the home that is connected is the one of the draft.
    const subject = await subjectAt(remote, doc, 0, editor);
    const draft = editor.lookup(doc.uri);
    panel.ask(
      remote,
      suggested && draft
        ? suggestedSubject(
            suggested.uri,
            draft,
            suggested.text,
            editor,
            doc.uri,
          )
        : subject,
      { compare: true },
    );
  }

  return {
    compare,
    changeHome: panel.changeHome,
    dispose() {
      command.dispose();
      panel.dispose();
    },
  };
}
