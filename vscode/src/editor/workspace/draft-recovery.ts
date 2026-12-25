import { type TextDocument, type Uri, window } from "vscode";

import { t } from "../../i18n.ts";
import { Draft, identity, type Snapshot } from "../drafts/draft.ts";
import type { RecoveryStore } from "../drafts/recovery-store.ts";
import {
  type LocalDraft,
  type TabAddress,
  validTime,
} from "../drafts/restore.ts";
import { openDocument } from "../open-document.ts";
import type { OpenDrafts } from "./open-drafts.ts";
import type { MountedFiles } from "./workspace-files.ts";

// How far behind the stored time of an edit may be while the person types.
const editTimeStep = 60_000;

// What VS Code does not keep about the text in a document.
export type Typing = {
  // Documents that showed the text of their draft. Any other unsaved text was
  // brought back by VS Code after a window reload, without reading the file.
  settled: WeakSet<TextDocument>;
  // When the person last typed in a document. Opening it, saving it, or getting
  // a new version from Home Assistant is not an edit.
  times: WeakMap<TextDocument, number>;
};

export function unsavedDocument(uri: Uri) {
  const doc = openDocument(uri);
  return doc?.isDirty ? doc : undefined;
}

export function tabAddress(uri: Uri, { home, ref, key }: Draft): TabAddress {
  return { uri: uri.toString(), home, ref, key };
}

export function tellNotUpdated() {
  void window.showWarningMessage(t("Could not update the local draft list."));
}

type Deps = {
  storage: RecoveryStore;
  mounted: MountedFiles;
  drafts: OpenDrafts;
  typing: Typing;
  // Something about the draft at this address is different.
  changed: (uri: Uri) => void;
};

// Keeps the draft of a tab for after a restart, together with the address and
// the revision it started from.
export class DraftRecovery {
  private readonly storage: RecoveryStore;
  private readonly mounted: MountedFiles;
  private readonly drafts: OpenDrafts;
  private readonly typing: Typing;
  private readonly changed: (uri: Uri) => void;
  // What Home Assistant is saving now.
  private readonly publishing: Set<Draft>;

  constructor({ storage, mounted, drafts, typing, changed }: Deps) {
    this.storage = storage;
    this.mounted = mounted;
    this.drafts = drafts;
    this.typing = typing;
    this.changed = changed;
    this.publishing = new Set();
  }

  tab(uri: Uri) {
    return this.storage.tab(this.tabKey(uri));
  }

  restorableTab(uri: Uri) {
    return this.storage.restorableTab(this.tabKey(uri));
  }

  forgetTab(uri: Uri) {
    return this.storage.forget(this.tabKey(uri));
  }

  persist(uri: Uri, draft: Draft) {
    // An action can give the draft the text that is in the editor by now.
    const doc = openDocument(uri);
    const at = doc && this.typing.times.get(doc);
    if (at !== undefined && doc?.getText() === draft.text) draft.edited = at;

    this.changed(uri);
    // Typing can go on while Home Assistant saves and gives a new revision.
    const unsaved = unsavedDocument(uri);
    if (unsaved && this.typing.settled.has(unsaved)) this.noteBase(uri, draft);
    return this.storage.persist(tabAddress(uri, draft), draft);
  }

  // Invalidate a late reply as soon as another tab starts reading the same
  // recovery copy, even if it uses a different URI or has already closed again.
  read(id: string, { home, ref, key }: Omit<TabAddress, "uri">) {
    const open = new Set(this.drafts.all().map(({ draft }) => draft));
    for (const draft of this.publishing)
      if (
        draft.home === home &&
        draft.kind === ref.kind &&
        draft.key === key &&
        !open.has(draft)
      )
        this.publishing.delete(draft);
    return this.storage.read(id);
  }

  // A clean undo copy ceases to apply once Home Assistant moves on.
  // Compare inside the storage queue so a more recent edit always wins.
  retirePrevious(uri: Uri, draft: Draft, saved?: Snapshot) {
    if (!saved?.previous || saved.text !== saved.base || draft.recovery) return;
    const address = tabAddress(uri, draft);
    const unedited = () => !draft.recovery;
    void this.storage
      .persistIfUnchanged(address, draft, saved, unedited)
      .catch(tellNotUpdated);
  }

  trackSave(uri: Uri, draft: Draft) {
    const { publishing } = this;
    const expected = draft.recovery;
    publishing.add(draft);
    return {
      persistClosed: async () => {
        const current = () => publishing.has(draft) && !this.drafts.at(uri);
        if (!expected || !current()) return false;
        const updated = await this.storage.persistIfUnchanged(
          tabAddress(uri, draft),
          draft,
          expected,
          current,
        );
        if (updated) this.changed(uri);
        return updated;
      },
      dispose() {
        publishing.delete(draft);
      },
    };
  }

  // Home Assistant refused to create this draft. If its tab was closed and
  // opened again meanwhile, that tab has a draft of its own with newer edits.
  async creationRejected(uri: Uri, draft: Draft) {
    const { home, ref, key } = draft;
    const id = await identity(home, ref.kind, key);
    const tab = this.drafts.addressOf(id) ?? uri;
    const open = this.drafts.at(tab)?.draft;
    if (open === draft) return this.persist(uri, draft);
    if (open) {
      if (open.key !== key || open.revision !== "creating") return;
      open.revision = "";
      return this.persist(tab, open);
    }

    // It can also have closed once more, with newer edits in the copy.
    const kept = await this.storage.read(id);
    if (kept?.revision !== "creating") return;
    await this.storage.persistIfUnchanged(
      tabAddress(uri, draft),
      new Draft(home, ref, { key, snapshot: { ...kept, revision: "" } }),
      kept,
      () => !this.drafts.at(tab),
    );
    this.changed(uri);
  }

  forgetMissing(entry: LocalDraft) {
    const isClosed = () =>
      !this.drafts
        .all()
        .some(
          ({ draft }) =>
            draft.home === entry.home &&
            draft.kind === entry.ref.kind &&
            draft.key === entry.key,
        );
    return this.storage.forgetMissing(entry, isClosed);
  }

  // Writes to storage at the first edit after a new revision, and after that
  // once in a while, so a window reload also brings back when it was edited.
  async rememberBase(uri: Uri, draft: Draft) {
    const { revision, key } = draft;
    // A new document can have taken this filename. The address is its own now.
    const listed = this.mounted.listed(uri);
    if (listed && listed.key !== key) return;

    const stored = this.tab(uri);
    const known = stored?.key === key && stored.revision === revision;
    const doc = unsavedDocument(uri);
    const edited = doc && this.typing.times.get(doc);
    const recent =
      edited === undefined ||
      (validTime(stored?.edited) &&
        Math.abs(edited - stored.edited) < editTimeStep);
    if (known && recent) return;
    await this.storage.remember(this.tabKey(uri), {
      ...tabAddress(uri, draft),
      revision,
      ...(edited !== undefined && { edited }),
    });
  }

  // For when nothing waits for it. Without a revision, saving after a window
  // reload asks for a comparison, so nothing gets lost when this fails.
  noteBase(uri: Uri, draft: Draft) {
    void this.rememberBase(uri, draft).catch(() => undefined);
  }

  private tabKey(uri: Uri) {
    return this.mounted.path(uri) ? uri.toString() : uri.authority;
  }
}
