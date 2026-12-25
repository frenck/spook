import { commands, type TextDocument, window, workspace } from "vscode";

import type { Away } from "../../connection/away.ts";
import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { showFailure } from "../open-update.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";
import {
  type Draft,
  type EditorAPI,
  identity,
  type ManagedDocument,
  render,
} from "./draft.ts";
import { editedSince } from "./edited-since.ts";
import type { Saved } from "./history/keeper.ts";
import type { HistoryItem } from "./history/versions.ts";
import { type Landed, savedName } from "./landing.ts";
import { sameContent } from "./merge-plan.ts";
import { historyItem } from "./previous.ts";

// A save that was sent, without an answer to say what became of it.
export type LostSave = {
  doc: TextDocument;
  draft: Draft;
  remote: Remote;
  submitted: string;
  config: ManagedDocument["config"];
  // What Home Assistant had right before. A new item has nothing.
  before?: ManagedDocument;
  // The address that a new dashboard asked for. Other new items get an ID from
  // Home Assistant, which only the lost answer had.
  path?: string;
};

export type SaveOutcome = "saved" | "unsaved" | "changed" | "unreadable";

type Options = {
  api: EditorAPI;
  files: Pick<
    DraftFiles,
    | "adopt"
    | "creationRejected"
    | "lookup"
    | "persist"
    | "reopenLocal"
    | "trackSave"
  >;
  current: () => Remote | undefined;
  away: () => Away | undefined;
  landed: (save: Landed) => void;
  keepPrevious?: (doc: TextDocument) => boolean;
  keepVersion: (doc: TextDocument, item: HistoryItem, save: Saved) => void;
  // Something about these drafts changed, so whatever shows them is behind.
  settled: () => void;
};

const busyDelay = 250;

const sameItem = (left: Draft, right: Draft) =>
  left.home === right.home &&
  left.kind === right.kind &&
  left.key === right.key;

// Looks once in the home what became of a save, and never sends it again. What
// was sent stays in memory, until it is clear or somebody leaves the home.
export function lostSaves({
  api,
  files,
  current,
  away,
  landed,
  keepPrevious,
  keepVersion,
  settled,
}: Options) {
  const waiting = new Set<LostSave>();
  let retry: ReturnType<typeof setTimeout> | undefined;
  let round = 0;

  // The tab can close and open again in the meantime, with a draft of its own.
  function openTab(draft: Draft) {
    for (const doc of workspace.textDocuments) {
      const live = doc.isClosed ? undefined : files.lookup(doc.uri);
      if (live && sameItem(live, draft)) return { doc, draft: live };
    }
  }

  async function readDashboard(remote: Remote, path: string) {
    const list = await remote.client.request<unknown>(
      "lovelace/dashboards/list",
    );
    if (!Array.isArray(list))
      throw new Error(t("Home Assistant did not return its dashboards."));
    if (!list.some((dashboard) => dashboard?.url_path === path)) return;
    return api.open(remote.home, { kind: "dashboard", id: path });
  }

  async function settle(save: LostSave, saved: ManagedDocument) {
    const { doc, draft, submitted, before } = save;
    const tab = openTab(draft);
    const live = tab?.draft ?? draft;
    const tracking = files.trackSave(doc.uri, live);
    live.settle(saved.revision, submitted);
    keepVersion(tab?.doc ?? doc, historyItem(live), {
      text: submitted,
      revision: saved.revision,
      config: saved.config,
      before,
    });

    // This save can be undone as well, like one that got its answer.
    if (
      before &&
      before.revision !== saved.revision &&
      tab &&
      keepPrevious?.(tab.doc)
    )
      live.recallPrevious(
        { text: render(before.config), revision: before.revision },
        saved.revision,
      );

    let kept = true;
    try {
      if (tab) await files.persist(tab.doc.uri, live);
      else kept = await tracking.persistClosed();
    } catch {
      void window.showWarningMessage(
        t(
          "Saved to Home Assistant, but the local recovery copy could not be updated.",
        ),
      );
    } finally {
      tracking.dispose();
    }
    return {
      doc: tab?.doc ?? doc,
      // A closed draft that changed since is newer than what was sent.
      newer: !kept || editedSince(live, tab?.doc, submitted),
    };
  }

  async function adopt(save: LostSave, path: string, saved: ManagedDocument) {
    const { doc, draft, submitted } = save;
    const ref = { kind: "dashboard" as const, id: path };
    keepVersion(
      doc,
      { home: draft.home, ref, key: saved.key },
      { text: submitted, revision: saved.revision, config: saved.config },
    );
    const kept = await files.adopt(doc.uri, draft, submitted, ref, saved);
    return { doc, newer: editedSince(kept, doc, submitted) };
  }

  async function look(
    save: LostSave,
    remote: Remote,
    checked: Landed["checked"],
  ): Promise<SaveOutcome | undefined> {
    const { doc, draft, submitted, config, path } = save;
    let saved;
    try {
      saved =
        path === undefined
          ? await draft.remote(api)
          : await readDashboard(remote, path);
    } catch {
      if (current() !== remote) return;
      const live = openTab(draft)?.draft;
      if (live) live.unanswered = path === undefined;
      return "unreadable";
    }
    if (current() !== remote) return;

    if (saved && sameContent(config, saved.config)) {
      const kept =
        path === undefined
          ? await settle(save, saved)
          : await adopt(save, path, saved);
      landed({
        ...kept,
        remote,
        ref: { kind: draft.kind, id: path ?? draft.ref.id },
        submitted,
        // Being saved does not say that Home Assistant runs it. A dashboard
        // only has to be there.
        loaded: draft.kind === "dashboard",
        first: path !== undefined,
        checked,
      });
      return "saved";
    }

    if (path !== undefined) {
      if (saved) return "changed";
      draft.revision = "";
      await files.creationRejected(doc.uri, draft);
      return "unsaved";
    }
    const live = openTab(draft)?.draft ?? draft;
    live.unanswered = draft.unanswered = false;
    return saved?.revision === draft.revision ? "unsaved" : "changed";
  }

  async function show({ draft }: LostSave) {
    const { home, ref, key } = draft;
    const doc =
      openTab(draft)?.doc ??
      (await files.reopenLocal({
        home,
        ref,
        key,
        id: await identity(home, ref.kind, key),
        dirty: false,
      }));
    await window.showTextDocument(doc, { preview: false });
    return doc;
  }

  async function offer(
    save: LostSave,
    message: string,
    ...actions: { title: string; command: string }[]
  ) {
    const choice = await window.showWarningMessage(message, ...actions);
    if (!choice) return;
    try {
      const doc = await show(save);
      await commands.executeCommand(choice.command, doc.uri);
    } catch (error) {
      showFailure(error, t("Could not edit this draft."));
    }
  }

  function tell(save: LostSave, outcome: SaveOutcome) {
    const { remote, draft, submitted, path } = save;
    const name = savedName(draft.ref, submitted);
    const home = homeName(remote);
    const compare = {
      title: t("Compare with Saved"),
      command: "spook.compareDocument",
    };

    if (outcome === "unsaved")
      void offer(
        save,
        t("{0} was not saved to {1}. Your draft is still here.", name, home),
        { title: t("Save to {0}", home), command: "spook.saveDocument" },
      );
    else if (path !== undefined && outcome === "changed")
      void offer(
        save,
        t(
          "{0} has a dashboard at {1}, but it is not the same as your draft. Spook cannot tell if your save made it. Check it before you create another one.",
          home,
          path,
        ),
      );
    else if (path !== undefined && outcome === "unreadable")
      void offer(
        save,
        t(
          "Spook could not check if {0} has your new dashboard. Your draft is still here. Check {0} before you create another one.",
          home,
        ),
      );
    else if (outcome === "changed")
      void offer(
        save,
        t(
          "{0} has a version of {1} that is not the one you saved. Your draft is still here.",
          home,
          name,
        ),
        { title: t("Resolve Changes…"), command: "spook.resolveChanges" },
        compare,
      );
    else if (outcome === "unreadable")
      void offer(
        save,
        t(
          "Spook could not read {0} in {1}, so your changes may be saved already. Your draft is still here. Compare the two before you save again.",
          name,
          home,
        ),
        compare,
      );
  }

  // For a save that got no answer while the home is still connected. Without an
  // outcome, the home has to come back first.
  async function sent(save: LostSave): Promise<SaveOutcome | undefined> {
    const { draft, remote } = save;
    for (const other of waiting)
      if (sameItem(other.draft, draft)) waiting.delete(other);

    // Signing out can also be what cut it off. Then nothing stays behind.
    const { home } = current() ?? away() ?? {};
    if (home !== draft.home) return;

    waiting.add(save);
    if (current() !== remote || remote.starting) return;
    const outcome = await look(save, remote, "connected");
    if (outcome === undefined || !waiting.delete(save)) return outcome;

    // Whoever saved it is still there, and goes on with both versions.
    if (outcome !== "changed" || save.path !== undefined) tell(save, outcome);
    return outcome;
  }

  // Ends the round that is going on, and the one that would come after it.
  function stop() {
    clearTimeout(retry);
    round++;
  }

  // Goes past everything that waits. There is one round at a time, and one
  // timer for all the drafts that somebody was busy with.
  async function check(remote: Remote) {
    stop();
    const own = round;
    let busy = false;
    for (const save of [...waiting]) {
      const { draft } = save;
      if (own !== round || current() !== remote) return;
      if (!waiting.has(save)) continue;
      const live = openTab(draft)?.draft ?? draft;
      if (live.busy) {
        busy = true;
        continue;
      }
      // Somebody already went on from another version.
      if (live.revision !== draft.revision) {
        waiting.delete(save);
        continue;
      }

      live.busy = true;
      const outcome = await look(save, remote, "reconnected")
        .catch(() => "unreadable" as const)
        .finally(() => {
          live.busy = false;
        });
      if (outcome === undefined || !waiting.delete(save)) continue;
      tell({ ...save, remote }, outcome);
      settled();
    }
    if (busy && own === round && current() === remote)
      retry = setTimeout(() => void check(remote), busyDelay);
  }

  return {
    sent,
    // A home that is starting does not have everything yet.
    changeHome(remote?: Remote) {
      stop();
      if (!remote || remote.starting) return;
      for (const save of waiting)
        if (save.draft.home !== remote.home) waiting.delete(save);
      void check(remote);
    },
    unconfirmed: (draft: Draft) =>
      [...waiting].some((save) => sameItem(save.draft, draft)),
    clear() {
      stop();
      waiting.clear();
    },
  };
}
