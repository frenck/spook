import { commands, env, Uri, window } from "vscode";

import { browserHome } from "../../connection/browser.ts";
import { editorLink } from "../../connection/entity-link.ts";
import { t } from "../../i18n.ts";
import type { DocumentRef, EditorAPI } from "../drafts/draft.ts";
import { takingItsTime } from "../taking-its-time.ts";
import { reportError } from "./document-commands.ts";
import type { DraftFiles } from "./draft-files.ts";
import type { ExplorerFile } from "./explorer-model.ts";

type SavedItem = { home: string; ref: DocumentRef; key: string };

// What the person selected that is saved in a home, and whether there is more
// of it here than there.
export function savedItems(
  api: Pick<EditorAPI, "open">,
  { lookup, localChanges }: Pick<DraftFiles, "lookup" | "localChanges">,
) {
  // From the sidebar, or else the editor in front.
  async function selected(
    target: Uri | ExplorerFile | undefined,
  ): Promise<SavedItem> {
    if (target && !(target instanceof Uri)) {
      const { remote, ref, savedKey } = target;
      const { home } = remote;
      const key = savedKey ?? (await takingItsTime(api.open(home, ref))).key;
      return { home, ref, key };
    }

    const uri = target ?? window.activeTextEditor?.document.uri;
    const draft = uri && lookup(uri);
    if (!draft) throw new Error(t("Select a Spook draft first."));
    if (draft.isNew)
      throw new Error(t("Save this draft to Home Assistant first."));
    return { home: draft.home, ref: draft.ref, key: draft.key };
  }

  async function hasLocalChanges({ home, ref, key }: SavedItem) {
    const { found } = await localChanges(undefined, home).catch(() => ({
      found: [],
    }));
    return found.some(
      (draft) => draft.ref.kind === ref.kind && draft.key === key,
    );
  }

  return { selected, hasLocalChanges };
}

// The way back from Open in VS Code: an automation or a script in the editor
// of Home Assistant itself.
export function openInHomeAssistant({
  selected,
  hasLocalChanges,
}: ReturnType<typeof savedItems>) {
  async function open(target?: Uri | ExplorerFile) {
    const item = await selected(target);
    const { kind } = item.ref;
    if (kind !== "automation" && kind !== "script")
      throw new Error(t("Open an automation or script first."));

    const base = await browserHome(item.home);
    if (!base) return;
    const link = Uri.parse(editorLink(base, kind, item.key));
    if (!(await env.openExternal(link)))
      throw new Error(t("Could not open Home Assistant in your browser."));

    if (await hasLocalChanges(item))
      void window.showInformationMessage(
        t(
          "Home Assistant shows the saved version. Your changes are only in VS Code.",
        ),
      );
  }

  return commands.registerCommand(
    "spook.openInHomeAssistant",
    async (target?: Uri | ExplorerFile) => {
      try {
        await open(target);
      } catch (error) {
        await reportError(error);
      }
    },
  );
}
