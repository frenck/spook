import { t } from "../../i18n.ts";
import { tooOldMessage } from "../too-old.ts";
import {
  commands,
  window,
  workspace,
  StatusBarAlignment,
  type ExtensionContext,
  type TextDocument,
  type Uri,
} from "vscode";
import { displayName } from "../../connection/home.ts";
import { homeName, onHomeNames } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { accessible } from "../accessibility.ts";
import { canCreate } from "./create.ts";
import type { Draft, EditorAPI, Snapshot } from "./draft.ts";
import { writerSince } from "./written.ts";
import { accessIssue, affectsDraft } from "./incoming.ts";
import { shorten } from "./shorten.ts";

// A change that somebody else saved in a document that is open here.
type News = {
  revision: string;
  // What this tab had before, kept in memory only until somebody looked.
  before?: string;
  // The revision of that version, also when its text is not known.
  from: string;
  byAgent: boolean;
  // The document took the change by itself, without edits in the way.
  reloaded: boolean;
  // Only known when Home Assistant told us at the time.
  at?: number;
  seen: boolean;
};

const recent = 60_000;
const nameLimit = 24;

type Options = {
  api: EditorAPI;
  lookup: (uri: Uri) => Draft | undefined;
  // The file has another text now, so VS Code has to read it again.
  changed: (uri: Uri) => void;
  stopInspection: (doc: TextDocument) => void;
  showChange: (
    doc: TextDocument,
    draft: Draft,
    before: { revision: string; text?: string },
  ) => Promise<void>;
  conflictChanged?: () => void;
  retirePrevious?: (uri: Uri, draft: Draft, saved?: Snapshot) => void;
  // A lost save has its own look at the home, and that one comes first.
  unconfirmed?: (draft: Draft) => boolean;
  // The home has what the draft has, so its local copy can go along.
  settled?: (doc: TextDocument, draft: Draft) => Promise<void>;
  // The item was deleted elsewhere, or another one took its place.
  gone?: (draft: Draft, issue: "gone" | "replaced", justNow: boolean) => void;
};

export function documentSync(
  context: ExtensionContext,
  {
    api,
    lookup,
    changed,
    stopInspection,
    showChange,
    conflictChanged,
    retirePrevious,
    unconfirmed = () => false,
    settled,
    gone,
  }: Options,
) {
  let remote: Remote | undefined;
  const queued = new Map<TextDocument, ReturnType<typeof setTimeout>>();
  const requests = new WeakMap<TextDocument, object>();
  const status = window.createStatusBarItem(
    "spook.incoming",
    StatusBarAlignment.Left,
    89,
  );
  status.name = t("Spook draft changes");
  const news = new WeakMap<Draft, News>();
  let expiry: ReturnType<typeof setTimeout> | undefined;

  function showSave(draft: Draft, home: Remote) {
    // Recovered drafts can outlive a change in the home's capabilities.
    // Publishing an existing draft reads the stored revision before writing.
    const { capabilities } = home.client.result;
    const supported = draft.isNew
      ? canCreate(home, draft.kind)
      : capabilities.includes(`${draft.kind}.open`) &&
        capabilities.includes(`${draft.kind}.save`);
    if (!supported || workspace.fs.isWritableFileSystem("spook") === false) {
      status.text = "$(lock) " + t("Save unavailable");
      status.tooltip = supported
        ? t("This draft is read-only.")
        : [
            tooOldMessage(draft.isNew ? "create" : "edit"),
            t("Your edits stay local."),
          ].join("\n");
      status.command = undefined;
      return;
    }
    const name = homeName(home);
    status.text =
      "$(cloud-upload) " + t("Save to {0}", homeName(home, nameLimit));
    status.tooltip = draft.isNew
      ? t(
          "This draft is not in {0} yet. Saving creates it there. Auto Save only keeps the draft.",
          name,
        )
      : t(
          "Your edits are not in {0} yet. Auto Save only keeps them as a draft.",
          name,
        );
    status.command = "spook.saveDocument";
  }

  function showConnect({ home }: Draft) {
    status.text = "$(plug) " + t("Connect to save");
    status.tooltip = t(
      "Connect to {0} to save. Your edits are not in Home Assistant yet. Auto Save only keeps them as a draft.",
      homeName(home),
    );
    status.command = "spook.connect";
  }

  // Saying that the edits are not in the home yet would be a guess.
  function showUnconfirmed(draft: Draft) {
    const name = homeName(draft.home);
    status.text = "$(warning) " + t("Save unconfirmed");
    if (!unconfirmed(draft)) {
      status.tooltip = t(
        "Spook could not check if {0} has your edits. Select to compare the two.",
        name,
      );
      status.command = "spook.compareDocument";
      return;
    }
    status.tooltip = t(
      "The answer to your save got lost, so {0} may have your edits already. Spook checks it when the home is back.",
      name,
    );
    status.command = remote ? undefined : "spook.connect";
  }

  function newsText({ byAgent }: News, now: boolean) {
    if (byAgent)
      return now
        ? t("Changed by an AI agent just now")
        : t("Changed by an AI agent");
    return now
      ? t("Changed in Home Assistant just now")
      : t("Changed in Home Assistant");
  }

  function showNews(draft: Draft, item: News) {
    const age = item.at === undefined ? recent : Date.now() - item.at;
    const now = age < recent;
    if (now) expiry = setTimeout(display, recent - age);

    status.text =
      "$(compare-changes) " + newsText(item, now) + " · " + t("See What");
    status.tooltip = draft.conflict
      ? t(
          "It was saved outside this tab. Your edits are still here. Select to see what changed.",
        )
      : t(
          "It was saved outside this tab, which already shows the new version. Select to see what changed.",
        );
    status.command = "spook.seeChange";
  }

  // Menus only offer the previous revision when there is one to go back to.
  let previousRevision = false;
  function showPrevious(available: boolean) {
    if (available === previousRevision) return;
    previousRevision = available;
    void commands.executeCommand(
      "setContext",
      "spook.previousRevision",
      available,
    );
  }

  function unseenNews(draft: Draft, dirty: boolean) {
    const item = news.get(draft);
    if (!item || item.seen) return;
    if (draft.conflict) return draft.home === remote?.home ? item : undefined;

    const untouched = !dirty && !draft.snapshot;
    return item.reloaded && untouched && draft.revision === item.revision
      ? item
      : undefined;
  }

  function heard(draft: Draft, change: Omit<News, "seen">) {
    if (news.get(draft)?.revision !== change.revision)
      news.set(draft, { ...change, seen: false });
  }

  function display() {
    clearTimeout(expiry);
    const doc = window.activeTextEditor?.document;
    const draft = doc && !doc.isClosed ? lookup(doc.uri) : undefined;
    const unseen = draft && unseenNews(draft, !!doc?.isDirty);
    showPrevious(!!draft?.hasPrevious);
    if (draft?.isNew) {
      if (draft.revision === "creating") {
        status.text = "$(warning) " + t("Creation unconfirmed");
        status.tooltip = t(
          "Check {0} for this {1} before creating another copy.",
          homeName(draft.home),
          t(draft.kind),
        );
        status.command = undefined;
      } else if (draft.home === remote?.home) showSave(draft, remote);
      else showConnect(draft);

      const category = displayName(draft.pendingCategory?.name, "");
      if (category && draft.revision !== "creating") {
        status.text += " · " + shorten(category, nameLimit);
        status.tooltip += " " + t("The selected category is “{0}”.", category);
      }
    } else if (draft?.accessIssue && draft.home === remote?.home) {
      const replaced = draft.accessIssue === "replaced";
      status.text = replaced
        ? "$(warning) " + t("Replaced in Home Assistant")
        : "$(warning) " + t("No longer editable");
      status.tooltip =
        (replaced
          ? t("Another item now uses this ID.")
          : t("Home Assistant can no longer open this item for editing.")) +
        " " +
        t(
          "Select to duplicate your YAML as a new local draft. Save the copy to create it in Home Assistant.",
        );
      status.command = "spook.duplicateDocument";
    } else if (draft && unseen) {
      showNews(draft, unseen);
    } else if (draft && draft.home === remote?.home && draft.conflict) {
      status.text = "$(compare-changes) " + t("Changed in Home Assistant");
      status.tooltip = t(
        "Your edits are still local. Review and merge the changes.",
      );
      status.command = "spook.resolveChanges";
    } else if (draft && (draft.unanswered || unconfirmed(draft))) {
      showUnconfirmed(draft);
    } else if (draft && (doc?.isDirty || draft.snapshot)) {
      // Auto Save only moves the edits to a draft. Nothing is in the home yet.
      if (draft.home === remote?.home) showSave(draft, remote);
      else showConnect(draft);
    } else if (
      draft?.kind === "dashboard" &&
      draft.home === remote?.home &&
      draft.revision &&
      !draft.busy &&
      !doc?.isDirty &&
      draft.fileText === draft.text
    ) {
      status.text = "$(browser) " + t("View Saved Dashboard");
      status.tooltip = t(
        "Open the saved view at the cursor in Home Assistant, or the saved dashboard if no view matches.",
      );
      status.command = "spook.viewDashboard";
    } else {
      status.command = undefined;
      status.hide();
      return;
    }
    // Keyboard focus should announce where a save goes, even without hover.
    status.accessibilityInformation = accessible(
      status.text.replace(/^\$\([a-z-]+\) /, ""),
      typeof status.tooltip === "string" && status.tooltip,
    );
    status.show();
  }

  function cancel(doc: TextDocument) {
    clearTimeout(queued.get(doc));
    queued.delete(doc);
    requests.delete(doc);
  }

  function schedule(doc: TextDocument, type?: string, event?: unknown) {
    const draft = lookup(doc.uri);
    const home = remote;
    if (
      !home ||
      !draft ||
      draft.isNew ||
      draft.home !== home.home ||
      unconfirmed(draft) ||
      (type && !affectsDraft(type, event, draft))
    )
      return;
    cancel(doc);
    const token = {};
    requests.set(doc, token);
    queued.set(
      doc,
      setTimeout(async () => {
        queued.delete(doc);
        if (doc.isClosed || home !== remote) return;
        if (draft.busy) {
          schedule(doc);
          return;
        }
        const revision = draft.revision;
        const result = await draft.remote(api, !!type).then(
          (saved) => ({ saved }),
          (error) => ({ issue: accessIssue(error) }),
        );
        if (
          doc.isClosed ||
          home !== remote ||
          requests.get(doc) !== token ||
          lookup(doc.uri) !== draft
        )
          return;
        if (draft.busy || draft.revision !== revision) {
          schedule(doc);
          return;
        }
        const previous = draft.accessIssue ?? draft.conflict;
        if ("saved" in result) {
          if (result.saved.revision !== revision) stopInspection(doc);
          const { recovery, snapshot } = draft;
          // Nobody looked at the last change yet? Then show both of them.
          const unseen = unseenNews(draft, doc.isDirty);
          const before = unseen?.before ?? draft.original;
          const from = unseen?.from ?? revision;
          const reloaded = draft.receive(
            result.saved,
            doc.getText(),
            doc.isDirty,
          );
          if ((reloaded || draft.conflict) && !draft.unanswered)
            heard(draft, {
              revision: result.saved.revision,
              before,
              from,
              byAgent: writerSince(result.saved, from) === "agent",
              reloaded,
              at: type ? Date.now() : undefined,
            });
          if (reloaded) changed(doc.uri);
          // The home has these edits already, from a save without an answer
          // or from somebody who made the same ones.
          if (snapshot && !draft.snapshot) {
            if (!doc.isDirty)
              window.setStatusBarMessage(
                t("Draft matches Home Assistant."),
                4000,
              );
            void settled?.(doc, draft).catch(() =>
              window.showWarningMessage(
                t("Could not update the local draft list."),
              ),
            );
          }
          if (recovery?.previous && !draft.recovery)
            retirePrevious?.(doc.uri, draft, recovery);
        } else if (result.issue) {
          stopInspection(doc);
          draft.markUnavailable(result.issue);
          // A home that is starting does not have everything yet.
          if (!home.starting)
            gone?.(
              draft,
              result.issue === "replaced" ? "replaced" : "gone",
              !!type,
            );
        }
        if (previous !== (draft.accessIssue ?? draft.conflict))
          conflictChanged?.();
        display();
      }, 250),
    );
  }

  function refresh(type?: string, event?: unknown) {
    for (const editor of window.visibleTextEditors)
      schedule(editor.document, type, event);
    display();
  }
  function changeHome(next?: Remote) {
    for (const doc of queued.keys()) cancel(doc);
    if (remote !== next) {
      for (const doc of workspace.textDocuments) {
        const draft = lookup(doc.uri);
        if (draft) draft.accessIssue = undefined;
      }
    }
    remote = next;
    refresh();
  }
  context.subscriptions.push(
    status,
    onHomeNames(display),
    window.onDidChangeActiveTextEditor(display),
    window.onDidChangeVisibleTextEditors(() => refresh()),
    window.onDidChangeWindowState((state) => {
      if (state.focused) refresh();
    }),
    workspace.onDidCloseTextDocument((doc) => {
      cancel(doc);
      if (window.activeTextEditor?.document === doc) display();
    }),
    workspace.onDidSaveTextDocument(display),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      const draft = lookup(document.uri);
      if (!draft) return;
      if (!contentChanges.length) {
        if (window.activeTextEditor?.document === document) display();
        return;
      }
      draft.editorChanged(document.getText(), document.isDirty);
      if (draft.conflict && !document.isDirty && !draft.snapshot)
        schedule(document);
      display();
    }),
    {
      dispose: () => {
        remote = undefined;
        clearTimeout(expiry);
        for (const doc of queued.keys()) cancel(doc);
      },
    },
  );
  // Shows what changed, and then stops telling about it.
  async function seeChange(doc: TextDocument, draft: Draft) {
    const item = unseenNews(draft, doc.isDirty);
    if (!item) return;
    await showChange(doc, draft, { revision: item.from, text: item.before });
    item.seen = true;
    item.before = undefined;
  }

  return { changeHome, refresh, display, seeChange };
}
