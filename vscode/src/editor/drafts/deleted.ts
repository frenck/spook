import { window } from "vscode";

import { homeName } from "../../connection/home-name.ts";
import { t } from "../../i18n.ts";
import { showFailure } from "../open-update.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";
import type { DocumentKind } from "./draft.ts";
import type { Removal } from "./manage-editor.ts";

export type DeletedItems = ReturnType<typeof deletedItems>;

// The text of something that is no longer in Home Assistant can still become a
// new draft. It never becomes the old item again.
export function deletedItems(
  openNew: DraftFiles["openNew"],
  sameVisit: () => () => boolean,
) {
  async function openAsNew(
    home: string,
    kind: DocumentKind,
    text: string,
    name: string,
  ) {
    const doc = await openNew(home, kind, text, name);
    await window.showTextDocument(doc, { preview: false });
  }

  async function offer({ remote, draft, name, text, loaded }: Removal) {
    const valid = sameVisit();
    const { kind } = draft;
    const message = [
      loaded
        ? t("Deleted {0} from {1}.", name, homeName(remote))
        : t(
            "Deleted {0}, but Home Assistant could not confirm the runtime change. Check its logs.",
            name,
          ),
      t(
        "You can keep its YAML as a new draft. Saving that can give it another ID, and what used the old one does not find it by itself.",
      ),
    ].join(" ");
    const keep = t("Keep as Draft");
    const choice = loaded
      ? await window.showInformationMessage(message, keep)
      : await window.showWarningMessage(message, keep);
    if (!choice) return;

    if (!valid())
      throw new Error(
        t(
          "This window let go of {0}, so the deleted text is gone.",
          homeName(remote),
        ),
      );
    await openAsNew(remote.home, kind, text, name);
  }

  return {
    openAsNew,
    // Nothing waits for the answer. It can come much later.
    offer(removal: Removal) {
      void offer(removal).catch((error) =>
        showFailure(error, t("Could not open this as a new draft.")),
      );
    },
  };
}
