import { type TextDocument, type Uri, window } from "vscode";

import { homeName } from "../../connection/home-name.ts";
import { t } from "../../i18n.ts";
import { lineEndsLike } from "../workspace/editor-text.ts";
import { quotesLike } from "../yaml/write.ts";
import { type Draft, type EditorAPI, render } from "./draft.ts";
import type { ReadGuard } from "./read-guard.ts";
import { replaceText } from "./replace-text.ts";
import { stage } from "./stage.ts";

type Deps = {
  api: EditorAPI;
  readGuard: ReadGuard;
  persist: (uri: Uri, draft: Draft) => Promise<void>;
  stopInspection: (doc: TextDocument) => void;
};

// Puts what the home has in the editor, and asks before edits get lost.
export async function reloadDraft(
  doc: TextDocument,
  draft: Draft,
  { api, readGuard, persist, stopInspection }: Deps,
) {
  const check = readGuard(doc, draft);
  const item = await draft.remote(api);
  check();
  const before = doc.getText();
  const text = lineEndsLike(quotesLike(render(item.config), before), before);
  const edited = doc.isDirty || !!draft.snapshot;

  // A save drops comments and formatting that Home Assistant does not keep.
  // The tab still has them, so leave it alone when there is nothing new.
  if (!edited && item.revision === draft.revision) {
    window.setStatusBarMessage(t("Draft matches Home Assistant."), 4000);
    return;
  }
  // Only edits can get lost. Without them, reloading just reloads.
  if (edited && before !== text) {
    const choice = await window.showWarningMessage(
      t(
        "Replace the draft of {0} with the saved {1} from {2}?",
        draft.ref.id,
        t(draft.kind),
        homeName(draft.home),
      ),
      { modal: true, detail: t("Local changes will be discarded.") },
      t("Reload"),
    );
    if (!choice) return;
    check();
    const latest = await draft.remote(api);
    check();
    if (latest.revision !== item.revision)
      throw new Error(t("Home Assistant changed again. Reload cancelled."));
  }

  let version = doc.version;
  if (before !== text) {
    if (!(await replaceText(doc, text)))
      throw new Error(t("Could not replace the draft."));
    version++;
    check(version);
    // The saved text is in the editor already, so nothing was cancelled.
    if (doc.getText() !== text)
      throw new Error(
        t("The draft changed while it reloaded. Review it before saving."),
      );
  }
  stopInspection(doc);
  draft.reset(item, text);
  await persist(doc.uri, draft);
  check(version, item.revision);
  if (doc.getText() !== text || !(await stage(doc)))
    throw new Error(t("Could not confirm the reloaded draft."));
}
