import {
  FileSystemError,
  languages,
  type TextDocument,
  type Uri,
} from "vscode";

import { t } from "../../i18n.ts";
import { messageOf } from "../../protocol/values.ts";
import {
  type DocumentRef,
  Draft,
  type EditorAPI,
  identity,
  render,
} from "../drafts/draft.ts";
import { restoreDraft, type TabAddress, validTime } from "../drafts/restore.ts";
import { quotesLike } from "../yaml/write.ts";
import type { DraftAddresses } from "./draft-addresses.ts";
import {
  type DraftRecovery,
  tabAddress,
  tellNotUpdated,
  type Typing,
  unsavedDocument,
} from "./draft-recovery.ts";
import { editorText } from "./editor-text.ts";
import type { HomeWorkspace } from "./home-workspace.ts";
import type { OpenDrafts } from "./open-drafts.ts";
import { unopenedFiles } from "./unopened.ts";
import type { MountedFiles } from "./workspace-files.ts";

const shows = (doc: TextDocument, text: string) =>
  editorText(doc.getText()) === editorText(text);

const alreadyOpen = () =>
  FileSystemError.Unavailable(
    t(
      "This document is already open. Close its other tab before reopening it here.",
    ),
  );

type Deps = {
  api: EditorAPI;
  startup: (() => Promise<unknown>) | undefined;
  folder: HomeWorkspace | undefined;
  mounted: MountedFiles;
  drafts: OpenDrafts;
  recovery: DraftRecovery;
  addresses: DraftAddresses;
  typing: Typing;
  // Something about the draft at this address is different.
  changed: (uri: Uri) => void;
};

// Finds the draft for a document that VS Code opens or brings back, and follows
// what happens in it from there.
export class DraftDocuments {
  private readonly deps: Deps;
  // One read for all requests for the same file at the same time.
  private readonly restoring: Map<string, Promise<void>>;
  private readonly recovering: Map<string, Promise<void>>;
  // Documents that got their language.
  private readonly initialized: WeakSet<TextDocument>;
  // Drafts that VS Code read, and has no document for yet.
  readonly unopened: ReturnType<typeof unopenedFiles>;

  constructor(deps: Deps) {
    this.deps = deps;
    this.restoring = new Map();
    this.recovering = new Map();
    this.initialized = new WeakSet();
    this.unopened = unopenedFiles((key) => deps.drafts.release(key));
  }

  async load(uri: Uri) {
    const key = uri.toString();
    const { drafts, typing } = this.deps;
    const typed = unsavedDocument(uri);
    if (typed && !typing.settled.has(typed)) return this.recover(typed);
    if (drafts.at(key)) return;

    let loading = this.restoring.get(key);
    if (!loading) {
      loading = this.restore(uri).finally(() => this.restoring.delete(key));
      this.restoring.set(key, loading);
    }
    await loading;
  }

  release(uri: Uri) {
    this.unopened.opened(uri.toString());
    this.deps.drafts.release(uri);
  }

  opened(doc: TextDocument) {
    const { uri } = doc;
    if (uri.scheme !== "spook") return;
    const { drafts, typing, addresses, recovery } = this.deps;
    const draft = drafts.at(uri)?.draft;
    if (!draft) {
      // Without a tab address there is nothing to restore. Saving says so.
      if (doc.isDirty) void this.recover(doc).catch(() => undefined);
      return;
    }
    if (!doc.isDirty && shows(doc, draft.fileText)) typing.settled.add(doc);

    // VS Code reopens the same document when its language changes. Apply
    // our default once and respect a subsequent manual language choice.
    if (this.initialized.has(doc)) return;
    this.initialized.add(doc);
    if (doc.languageId === "yaml" || doc.languageId === "plaintext")
      void languages.setTextDocumentLanguage(doc, "spook-yaml").then(
        undefined,
        () => undefined, // The editor may have closed in the meantime.
      );
    this.unopened.opened(uri.toString());
    addresses.forget(uri);
    if (typing.settled.has(doc)) recovery.noteBase(uri, draft);
  }

  edited(doc: TextDocument, contentChanged: boolean) {
    const { uri } = doc;
    if (uri.scheme !== "spook") return;
    const { drafts, typing, recovery } = this.deps;
    const draft = drafts.at(uri)?.draft;
    // The first key can arrive before VS Code calls the document unsaved.
    if (contentChanged) typing.times.set(doc, Date.now());
    if (!doc.isDirty) {
      if (!draft) return;
      this.reverted(doc);
      if (shows(doc, draft.fileText)) {
        typing.settled.add(doc);
        typing.times.delete(doc);
      }
    } else if (draft && typing.settled.has(doc)) recovery.noteBase(uri, draft);
    else void this.recover(doc).catch(() => undefined);
  }

  // Undo during a save can bring back a version that was saved before. VS Code
  // then sees no unsaved changes and never writes it, so the draft would keep
  // the undone text. The file time stays the same: with a newer one, VS Code
  // could refuse the next save.
  saved(doc: TextDocument) {
    const { uri } = doc;
    if (uri.scheme !== "spook" || doc.isDirty) return;
    const { drafts, recovery } = this.deps;
    const open = drafts.at(uri);
    if (!open) return;
    const { draft } = open;
    if (draft.fileText !== open.written || shows(doc, draft.fileText)) return;

    draft.text = doc.getText();
    draft.edited = Date.now();
    open.written = draft.text;
    void recovery.persist(uri, draft).catch(tellNotUpdated);
  }

  // Reverting typing that VS Code brought back leaves a document like any other.
  private reverted(doc: TextDocument) {
    const open = this.deps.drafts.at(doc.uri);
    const saved = open?.broughtBack?.saved;
    if (!saved) return;
    const text = quotesLike(render(saved.config), doc.getText());
    if (!shows(doc, text)) return;
    delete open.broughtBack;
    open.draft.reset(saved, text);
    this.deps.changed(doc.uri);
  }

  // Which document this file is, also when no tab or search said so yet.
  private async addressOf(uri: Uri): Promise<TabAddress> {
    const { addresses, folder, mounted } = this.deps;
    const known = await addresses.find(uri);
    const native = folder && mounted.path(uri);
    const address =
      known ??
      (native && {
        ...(await mounted.entry(uri)),
        uri: uri.toString(),
        home: folder.home,
      });
    if (!address || address.uri !== uri.toString())
      throw FileSystemError.FileNotFound(uri);
    return address;
  }

  // Whether this file of the folder is still the one of that document.
  private stillMounted(uri: Uri, home: string, ref: DocumentRef) {
    const { folder, mounted } = this.deps;
    if (!folder || !mounted.path(uri)) return true;
    return (
      home === folder.home &&
      mounted.source(home, ref)?.toString() === uri.toString()
    );
  }

  private isOpenElsewhere(id: string, uri: Uri) {
    const { drafts } = this.deps;
    const open = drafts.addressOf(id);
    return !!open && open.toString() !== uri.toString() && !!drafts.at(open);
  }

  private async restore(uri: Uri) {
    const { api, startup, drafts, recovery } = this.deps;
    const address = await this.addressOf(uri);
    const { home, ref, key } = address;
    // The tab keeps its address when its home goes on under another key.
    const id = await identity(home, ref.kind, key);
    if (!this.stillMounted(uri, home, ref))
      throw FileSystemError.FileNotFound(uri);

    const saved = await recovery.read(id, address);
    const draft = await restoreDraft(address, id, saved, api, startup).catch(
      (error) => {
        throw FileSystemError.Unavailable(
          messageOf(
            error,
            t("Reconnect to Home Assistant to restore this tab."),
          ),
        );
      },
    );
    if (drafts.at(uri)) return;
    const now = recovery.tab(uri);
    if (draft.isNew && now && now.key !== draft.key)
      throw FileSystemError.Unavailable(
        t("This draft was already created. Open its saved item instead."),
      );
    if (this.isOpenElsewhere(id, uri)) throw alreadyOpen();
    recovery.retirePrevious(uri, draft, saved);
    drafts.add(id, uri, draft);
    this.unopened.add(uri.toString());
  }

  private recover(doc: TextDocument) {
    const key = doc.uri.toString();
    let task = this.recovering.get(key);
    if (!task) {
      // A search may be reading the file. That must not decide the revision.
      task = Promise.resolve(this.restoring.get(key))
        // What asked for that read gets its error.
        .catch(() => undefined)
        .then(() => this.recoverTyping(doc))
        .finally(() => this.recovering.delete(key));
      this.recovering.set(key, task);
    }
    return task;
  }

  // Its draft must keep the revision the typing started from, never today's.
  private async recoverTyping(doc: TextDocument) {
    const { drafts, recovery, typing } = this.deps;
    const { uri } = doc;
    const known = drafts.at(uri)?.draft;
    const address =
      (await recovery.restorableTab(uri)) ?? (known && tabAddress(uri, known));
    if (!address || address.uri !== uri.toString())
      throw FileSystemError.FileNotFound(uri);

    const { home, ref, key } = address;
    const id = await identity(home, ref.kind, key);
    const saved = await recovery.read(id, address);
    if (doc.isClosed) return;
    // A copy without edits only holds the previous version, for undoing a save.
    const staged =
      saved &&
      (saved.text !== saved.base || saved.revision === address.revision);
    if (!staged && key.startsWith("new:"))
      throw FileSystemError.FileNotFound(uri);
    if (this.isOpenElsewhere(id, uri)) throw alreadyOpen();

    // An unknown revision matches nothing, so saving asks for a comparison.
    const snapshot = staged
      ? saved
      : { text: doc.getText(), revision: address.revision ?? "" };
    typing.settled.add(doc);
    // The person may have typed on while this was read.
    if (!typing.times.has(doc) && validTime(address.edited))
      typing.times.set(doc, address.edited);
    // VS Code compares this time with its backup. Saving checks for changes in
    // Home Assistant itself, so never claim that this file is newer.
    const open = drafts.add(
      id,
      uri,
      new Draft(home, ref, { key, snapshot }),
      0,
    );
    if (!staged) open.broughtBack = {};
    this.deps.changed(uri);
    this.opened(doc);
  }
}
