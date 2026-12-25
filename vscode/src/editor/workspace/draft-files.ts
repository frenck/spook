import {
  commands,
  EventEmitter,
  type ExtensionContext,
  type FileChangeEvent,
  FileChangeType,
  type TextDocument,
  type Uri,
  window,
  workspace,
} from "vscode";

import { homeName, onHomeNames } from "../../connection/home-name.ts";
import { joinedHomes } from "../../connection/joined.ts";
import { t } from "../../i18n.ts";
import {
  type DocumentRef,
  Draft,
  type EditorAPI,
  identity,
  type ManagedDocument,
  type PendingCategory,
  type Snapshot,
} from "../drafts/draft.ts";
import { RecoveryStore } from "../drafts/recovery-store.ts";
import {
  type LocalDraft,
  longAgo,
  type TabAddress,
} from "../drafts/restore.ts";
import { openDocument } from "../open-document.ts";
import { adoptDraft } from "./adopt-draft.ts";
import { savedTexts } from "./comparisons.ts";
import { detachedUri, DraftAddresses, newUri } from "./draft-addresses.ts";
import { DraftDocuments } from "./draft-documents.ts";
import { DraftFileSystem } from "./draft-file-system.ts";
import {
  DraftRecovery,
  tellNotUpdated,
  type Typing,
  unsavedDocument,
} from "./draft-recovery.ts";
import { workspaceHome } from "./home-workspace.ts";
import { OpenDrafts } from "./open-drafts.ts";
import { workspaceFiles } from "./workspace-files.ts";

function tellLeftBehind(drafts: TabAddress[]) {
  if (!drafts.length) return;
  const show = t("Show Local Drafts");
  void window
    .showInformationMessage(
      drafts.length === 1
        ? t(
            "{0} has a draft from both addresses of this home. Both are under Local Drafts. Compare them, and discard the one you do not need.",
            drafts[0].ref.id,
          )
        : t(
            "{0} items have a draft from both addresses of this home. All of them are under Local Drafts. Compare them, and discard the ones you do not need.",
            drafts.length,
          ),
      show,
    )
    .then((choice) => {
      if (choice) void commands.executeCommand("spook.showLocalChanges");
    });
}

// VS Code owns saving the local buffer. Only the explicit command holds a
// reference to the editor API and can publish changes to Home Assistant.
export function registerFiles(
  context: ExtensionContext,
  api: EditorAPI,
  startup?: () => Promise<unknown>,
) {
  const storage = new RecoveryStore(context, joinedHomes(context.globalState));
  // The drafts are still there, and the next start tries again.
  void storage.moved.then(tellLeftBehind, () => undefined);
  const events = new EventEmitter<FileChangeEvent[]>();
  const decorations = new EventEmitter<Uri>();
  const changed = (uri: Uri) => decorations.fire(uri);

  const folder = workspaceHome(context);
  const mounted = workspaceFiles(folder, startup, (changes) => {
    for (const { type, uri } of changes) {
      const replaced =
        type === FileChangeType.Created &&
        mounted.listed(uri)?.key !== recovery.tab(uri)?.key;
      if (type === FileChangeType.Deleted || replaced)
        void recovery.forgetTab(uri).catch(tellNotUpdated);
    }
    events.fire(changes);
  });

  const drafts = new OpenDrafts();
  const typing: Typing = { settled: new WeakSet(), times: new WeakMap() };
  const shared = { api, startup, folder, mounted, drafts, typing, changed };
  const recovery = new DraftRecovery({ ...shared, storage });
  const addresses = new DraftAddresses(drafts, recovery, mounted);
  const documents = new DraftDocuments({ ...shared, recovery, addresses });
  const provider = new DraftFileSystem({
    ...shared,
    events,
    documents,
    recovery,
    addresses,
  });

  const lookup = (uri: Uri) => drafts.at(uri)?.draft;
  const comparisons = savedTexts(
    (uri) => openDocument(uri)?.getText() ?? lookup(uri)?.fileText,
  );

  const lastEdited = (doc: TextDocument, draft: Draft) =>
    doc.isDirty ? typing.times.get(doc) : draft.edited;

  async function hasDrafts(home?: string) {
    const attached = () =>
      drafts
        .all()
        .some(({ draft }) => home === undefined || draft.home === home);
    return attached() || (await storage.hasDrafts(home)) || attached();
  }

  async function localChanges(
    cache?: Map<string, LocalDraft | null>,
    home?: string,
    missing?: LocalDraft[],
  ) {
    const open = workspace.textDocuments.flatMap((doc) => {
      const draft = lookup(doc.uri);
      return draft && (home === undefined || draft.home === home)
        ? [
            {
              draft,
              dirty: doc.isDirty,
              text: cache && doc.isDirty ? doc.getText() : undefined,
              edited: lastEdited(doc, draft),
            },
          ]
        : [];
    });
    return storage.list(open, cache, home, missing);
  }

  // Two homes are about to become one, and then a document has one draft.
  // Typing lives in its tab only, so what was typed in the same document of
  // both becomes a local draft first. The next start then keeps the two apart.
  async function keepBoth(from: string, into: string) {
    const { found } = await localChanges();
    const item = (kind: string, key: string) => JSON.stringify([kind, key]);
    const changedIn = (home: string) =>
      new Set(
        found
          .filter((entry) => entry.home === home)
          .map(({ ref, key }) => item(ref.kind, key)),
      );
    const [one, other] = [changedIn(from), changedIn(into)];

    for (const doc of workspace.textDocuments) {
      const draft = doc.isDirty && lookup(doc.uri);
      if (!draft || (draft.home !== from && draft.home !== into)) continue;
      const changed = item(draft.kind, draft.key);
      if (one.has(changed) && other.has(changed) && !(await doc.save()))
        return false;
    }
    return true;
  }

  async function forgetMissing(entry: LocalDraft) {
    const removed = await recovery.forgetMissing(entry);
    if (removed) changed(detachedUri(entry.id, entry.home, entry.ref));
    return removed;
  }

  async function openRegistered(uri: Uri) {
    const open = drafts.at(uri);
    try {
      return await workspace.openTextDocument(uri);
    } catch (error) {
      if (open && drafts.at(uri) === open && !openDocument(uri))
        documents.release(uri);
      throw error;
    }
  }

  async function reopenLocal({ home, ref, key, id }: LocalDraft) {
    const live = () =>
      workspace.textDocuments.find((doc) => {
        const draft = lookup(doc.uri);
        return (
          draft?.home === home && draft.kind === ref.kind && draft.key === key
        );
      });
    const active = live();
    if (active) return active;
    const snapshot = await recovery.read(id, { home, ref, key });
    const opened = live();
    if (opened) return opened;
    if (!snapshot || snapshot.text === snapshot.base)
      throw new Error(t("This draft is no longer saved locally."));

    const uri = await reopenedUri({ home, ref, key, id });
    const registered = recovery.tab(uri);
    if (key.startsWith("new:") && registered && registered.key !== key)
      throw new Error(
        t("This draft was already created. Open its saved item instead."),
      );
    if (!drafts.at(uri))
      drafts.add(id, uri, new Draft(home, ref, { key, snapshot }));
    return openRegistered(uri);
  }

  // Do not resolve a possibly reused mounted filename through the live catalog.
  async function reopenedUri({
    home,
    ref,
    key,
    id,
  }: Omit<LocalDraft, "dirty">) {
    if (key.startsWith("new:")) return newUri(id, home, ref);
    const uri = mounted.source(home, ref);
    return uri &&
      (await recovery.restorableTab(uri))?.key === key &&
      !drafts.at(uri)
      ? uri
      : detachedUri(id, home, ref);
  }

  async function openNew(
    home: string,
    kind: DocumentRef["kind"],
    text: string,
    label?: string,
    pendingCategory?: PendingCategory,
    calledAs?: string,
  ) {
    const key = "new:" + crypto.randomUUID();
    const ref = { kind, id: label || "New " + kind };
    const id = await identity(home, kind, key);
    const uri = newUri(id, home, ref);
    const edited = Date.now();
    const draft = new Draft(home, ref, {
      key,
      snapshot: { revision: "", text, pendingCategory, calledAs, edited },
    });
    await recovery.persist(uri, draft);
    drafts.add(id, uri, draft);
    return openRegistered(uri);
  }

  async function discard(uri: Uri, draft: Draft) {
    const id = await identity(draft.home, draft.kind, draft.key);
    const open = lookup(uri);
    if (
      !draft.isNew ||
      (open && open !== draft) ||
      recovery.tab(uri)?.key !== draft.key
    )
      return;
    await storage.remove(id);
    await recovery.forgetTab(uri);
    drafts.release(uri);
    changed(uri);
    events.fire([{ type: FileChangeType.Deleted, uri }]);
  }

  async function attach(home: string, ref: DocumentRef, item: ManagedDocument) {
    const uri = await addresses.source(home, ref, item.key);
    const id = await identity(home, ref.kind, item.key);
    if (unsavedDocument(uri)) await documents.load(uri);
    const saved = await recovery.read(id, { home, ref, key: item.key });
    const existing = lookup(uri);
    if (existing && existing.key !== item.key)
      throw new Error(
        t("This file was replaced. Close the old tab before opening it again."),
      );
    if (existing) {
      existing.ref = ref;
      return uri;
    }

    const draft = new Draft(home, ref, item, saved);
    recovery.retirePrevious(uri, draft, saved);
    drafts.add(id, uri, draft);
    documents.unopened.add(uri.toString());
    // For one from long ago, the status bar says how old it is.
    if (saved && saved.text !== saved.base && !longAgo(saved.edited))
      void window.showInformationMessage(
        t(
          "Recovered a local draft of {0}. Compare with Home Assistant before saving.",
          ref.id,
        ),
      );
    return uri;
  }

  context.subscriptions.push(
    mounted,
    {
      dispose() {
        documents.unopened.clear();
        addresses.clear();
      },
    },
    events,
    decorations,
    // The tooltip of a draft says which home it is for.
    onHomeNames(() => {
      for (const { uri } of drafts.all()) changed(uri);
    }),
    window.registerFileDecorationProvider({
      onDidChangeFileDecorations: decorations.event,
      provideFileDecoration(uri) {
        const draft = uri.scheme === "spook" ? lookup(uri) : undefined;
        if (!draft?.snapshot) return;
        return {
          badge: "M",
          tooltip: t("Not saved to {0} yet", homeName(draft.home)),
        };
      },
    }),
    workspace.registerFileSystemProvider("spook", provider, {
      isCaseSensitive: true,
    }),
    ...comparisons.subscriptions,
    workspace.onDidOpenTextDocument((doc) => documents.opened(doc)),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) =>
      documents.edited(document, contentChanges.length > 0),
    ),
    workspace.onDidSaveTextDocument((doc) => documents.saved(doc)),
    workspace.onDidCloseTextDocument((doc) => {
      // Changing language mode reopens the same, still-live document.
      if (doc.isClosed && doc.uri.scheme === "spook")
        documents.release(doc.uri);
    }),
  );
  // Tabs with unsaved typing can be back before this extension starts.
  for (const doc of workspace.textDocuments)
    if (doc.isDirty) documents.opened(doc);

  return {
    mounted,
    lookup,
    file: (uri: Uri) => provider.file(uri),
    changed: (uri: Uri) => provider.changed(uri),
    onDraftChange: decorations.event,

    openNew,
    openRegistered,
    reopenLocal,
    attach,
    adopt: (
      uri: Uri,
      previous: Draft,
      submitted: string,
      ref: DocumentRef,
      item: ManagedDocument,
    ) =>
      adoptDraft(
        { uri, previous, submitted, ref, item },
        storage,
        recovery,
        drafts,
      ),
    discard,

    persist: (uri: Uri, draft: Draft) => recovery.persist(uri, draft),
    trackSave: (uri: Uri, draft: Draft) => recovery.trackSave(uri, draft),
    creationRejected: (uri: Uri, draft: Draft) =>
      recovery.creationRejected(uri, draft),
    retirePrevious: (uri: Uri, draft: Draft, saved?: Snapshot) =>
      recovery.retirePrevious(uri, draft, saved),

    hasDrafts,
    localChanges,
    keepBoth,
    lastEdited,
    forgetMissing,
    copies: storage.copies.bind(storage),
    dashboardCopies: storage.dashboardCopies.bind(storage),

    sourceUri: (home: string, ref: DocumentRef, key: string) =>
      addresses.source(home, ref, key),
    referenceUri: (
      home: string,
      ref: DocumentRef,
      key: string,
      local?: LocalDraft,
    ) => addresses.reference(home, ref, key, local),
    originalComparison: comparisons.originalComparison,
    comparison: comparisons.comparison,
  };
}

export type DraftFiles = ReturnType<typeof registerFiles>;
