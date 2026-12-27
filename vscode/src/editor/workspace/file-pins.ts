import { commands, type ExtensionContext, type Uri, window } from "vscode";

import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { DocumentRef, Draft } from "../drafts/draft.ts";
import {
  type ExplorerFile,
  type ExplorerFolder,
  pinnedFiles,
} from "./explorer-model.ts";
import { pinLimit, type recentDocuments } from "./recent.ts";

export type FilePins = Pick<
  ReturnType<typeof recentDocuments>,
  "list" | "pins" | "setPinned"
>;

type PinsHost = {
  store: FilePins;
  current: () => Remote | undefined;
  roots: () => ExplorerFolder[];
  lookup: (uri: Uri) => Draft | undefined;
  redraw: () => void;
};

export function registerFilePins(
  context: ExtensionContext,
  { store, current, roots, lookup, redraw }: PinsHost,
) {
  async function change(remote: Remote, ref: DocumentRef, pinned: boolean) {
    if (remote !== current()) return;
    try {
      await store.setPinned(remote.home, ref, pinned);
    } catch {
      if (remote === current())
        void window.showErrorMessage(
          pinned && store.pins(remote.home).length >= pinLimit
            ? t(
                "This home has {0} pinned items. Use Unpin in Home to make room.",
                pinLimit,
              )
            : t("Could not update pinned items on this device."),
        );
      return;
    }
    if (remote === current()) redraw();
  }

  function fromTree(file: ExplorerFile, pinned: boolean) {
    if (file?.ref && file.remote && file.remote === current())
      return change(file.remote, file.ref, pinned);
  }

  async function unpin() {
    const remote = current();
    if (!remote) return;
    const refs = store.pins(remote.home);
    if (!refs.length) {
      void window.showInformationMessage(
        t("No items are pinned for this home."),
      );
      return;
    }
    const files = pinnedFiles(roots(), refs);
    const selected = await window.showQuickPick(
      refs.map((ref) => {
        const file = files.find(
          (item) => item.ref.kind === ref.kind && item.ref.id === ref.id,
        );
        return {
          label: file?.label ?? ref.id,
          description: file ? file.filename : ref.kind,
          ref,
        };
      }),
      {
        title: t("Unpin in Home") + " · " + homeName(remote),
        placeHolder: t("Remove a shortcut from this device"),
      },
    );
    if (selected) await change(remote, selected.ref, false);
  }

  context.subscriptions.push(
    commands.registerCommand("spook.pinDocument", (file?: ExplorerFile) => {
      if (file) return fromTree(file, true);
      const doc = window.activeTextEditor?.document;
      const draft = doc && lookup(doc.uri);
      const remote = current();
      if (remote && draft && !draft.isNew && draft.home === remote.home)
        return change(remote, draft.ref, true);
    }),
    commands.registerCommand("spook.unpinDocument", (file?: ExplorerFile) =>
      file ? fromTree(file, false) : unpin(),
    ),
  );
}
