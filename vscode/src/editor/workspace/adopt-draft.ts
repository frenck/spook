import { type Uri, window } from "vscode";

import { t } from "../../i18n.ts";
import {
  type DocumentRef,
  Draft,
  identity,
  type ManagedDocument,
} from "../drafts/draft.ts";
import type { RecoveryStore } from "../drafts/recovery-store.ts";
import type { DraftRecovery } from "./draft-recovery.ts";
import type { OpenDrafts } from "./open-drafts.ts";

type Creation = {
  uri: Uri;
  previous: Draft;
  submitted: string;
  // What Home Assistant made of it.
  ref: DocumentRef;
  item: ManagedDocument;
};

// VS Code keeps the original tab URI. Subsequent saves must use the
// registered entity and revision, including after a window reload. Gives the
// draft that goes on, with everything that was typed since.
export async function adoptDraft(
  { uri, previous, submitted, ref, item }: Creation,
  storage: RecoveryStore,
  recovery: DraftRecovery,
  drafts: OpenDrafts,
) {
  const { home } = previous;
  const id = await identity(home, ref.kind, item.key);
  const old = await identity(home, ref.kind, previous.key);
  const asSaved = ({ text, edited }: Pick<Draft, "text" | "edited">) =>
    new Draft(home, ref, item, {
      revision: item.revision,
      text,
      base: submitted,
      edited,
    });
  const tab = () => drafts.addressOf(old) ?? uri;
  const waiting = () => {
    const open = drafts.at(tab());
    return open?.draft.key === previous.key ? open : undefined;
  };

  // The item can have a draft already, from a tab of its own. Neither of the
  // two may go over the other, so both stay under Local Drafts. One that cannot
  // be read counts too.
  let draft: Draft | undefined;
  try {
    const other = await storage.read(id);
    if (other && other.text !== other.base)
      throw new Error("This item has a draft of its own");

    // The tab can close, open again and close once more while the home makes
    // the item. So go on until nothing newer is left at the old address.
    for (let moved = false; !moved;) {
      const open = waiting();
      const kept = open ? undefined : await storage.read(old);
      const place = tab();
      draft = asSaved(open?.draft ?? kept ?? previous);
      if (open) {
        draft.busy = true;
        drafts.replace(open, old, id, draft);
      }
      await recovery.persist(place, draft);
      await recovery.rememberBase(place, draft);

      if (open) await storage.remove(old);
      moved =
        !!open ||
        (await storage.removeIfUnchanged(old, kept, () => !waiting()));
    }
  } catch {
    void window.showWarningMessage(
      t(
        "Created {0} in Home Assistant. VS Code couldn't finish updating local recovery. Keep a copy of any further edits before closing this window.",
        ref.id,
      ),
    );
  } finally {
    if (draft) draft.busy = false;
  }
  return draft;
}
