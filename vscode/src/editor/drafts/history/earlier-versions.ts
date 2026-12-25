import {
  commands,
  type QuickPickItem,
  QuickPickItemKind,
  type TextDocument,
  Uri,
  window,
  workspace,
} from "vscode";

import type { Away } from "../../../connection/away.ts";
import { homeName } from "../../../connection/home-name.ts";
import type { Remote } from "../../../connection/session.ts";
import { agoText, locale, momentText, t } from "../../../i18n.ts";
import { showFailure } from "../../open-update.ts";
import { takingItsTime } from "../../taking-its-time.ts";
import type { DraftFiles } from "../../workspace/draft-files.ts";
import type { ExplorerFile } from "../../workspace/explorer-model.ts";
import type { DeletedItems } from "../deleted.ts";
import type { DocumentRef, EditorAPI, ManagedDocument } from "../draft.ts";
import { accessIssue } from "../incoming.ts";
import { historyItem } from "../previous.ts";
import { changesText } from "./changes.ts";
import type { VersionKeeper } from "./keeper.ts";
import type { PutBack } from "./put-back.ts";
import { ended, type HistoryItem, type Version } from "./versions.ts";

type Options = {
  api: EditorAPI;
  files: Pick<DraftFiles, "lookup" | "sourceUri" | "originalComparison">;
  current: () => Remote | undefined;
  away: () => Away | undefined;
  keeper: VersionKeeper;
  // Opens the draft of an item without showing it.
  openDraft: (
    remote: Remote,
    ref: DocumentRef,
    key: string,
  ) => Promise<TextDocument | undefined>;
  putBack: PutBack;
  deleted: DeletedItems;
  sameVisit: () => () => boolean;
};

// What Home Assistant has now. Not being able to read it is something else
// than having no such item.
type Now =
  | { state: "saved"; item: ManagedDocument }
  | { state: "gone" | "away" | "unreadable" };

type Row = QuickPickItem & { version?: Version };

function capitalized(text: string) {
  return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
}

// Today and yesterday by name, any other day by its date.
function dayText(at: number, now: number) {
  const midnight = (time: number) => new Date(time).setHours(0, 0, 0, 0);
  // Rounded, as a day with a clock change does not take 24 hours.
  const days = Math.round((midnight(now) - midnight(at)) / 86_400_000);
  return capitalized(
    days === 0 || days === 1
      ? new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(
          -days,
          "day",
        )
      : new Intl.DateTimeFormat(locale, { dateStyle: "full" }).format(at),
  );
}

function outsideText({ by }: Version) {
  if (by === "agent") return t("Changed by an AI agent");
  if (by === "vscode") return t("Saved in VS Code");
  return t("Changed outside VS Code");
}

function originText(version: Version) {
  const { origin, changes } = version;
  switch (origin) {
    case "before":
      return t("Found in Home Assistant, before the first change kept here");
    case "outside":
      return outsideText(version);
    case "deleted":
      return t("Deleted here");
    case "gone":
      return t("No longer editable");
    case "replaced":
      return t("Replaced in Home Assistant");
    case "saved":
      // Only the save that created an item has nothing to compare with.
      return changes ? "" : t("Created here");
  }
}

export function versionRows(
  versions: Version[],
  revision?: string,
  now = Date.now(),
): Row[] {
  const time = new Intl.DateTimeFormat(locale, { timeStyle: "short" });
  const inUse = versions.find(
    (version) => version.revision === revision && !ended(version),
  );
  const rows: Row[] = [];
  let day: string | undefined;

  for (const version of versions) {
    const { at, changes, origin, found, unseen } = version;
    const next = dayText(at, now);
    if (next !== day)
      rows.push({ label: next, kind: QuickPickItemKind.Separator });
    day = next;

    rows.push({
      label: time.format(at),
      description: agoText(at, now),
      detail: [
        version === inUse && t("In Home Assistant now"),
        originText(version),
        changes && changesText(changes),
        unseen && t("Spook did not see the version from before this change."),
        // The one from before says that in its own words.
        found && origin !== "before" && t("Found at this time"),
      ]
        .filter(Boolean)
        .join(" · "),
      version,
    });
  }
  return rows;
}

function itemName({ name }: Version, { ref }: HistoryItem) {
  return name ?? ref.id;
}

export function earlierVersions({
  api,
  files,
  current,
  away,
  keeper,
  openDraft,
  putBack,
  deleted,
  sameVisit,
}: Options) {
  const { lookup } = files;

  function openTab({ home, ref, key }: HistoryItem) {
    return workspace.textDocuments.find((doc) => {
      const draft = lookup(doc.uri);
      return (
        !doc.isClosed &&
        draft?.home === home &&
        draft.kind === ref.kind &&
        draft.key === key
      );
    });
  }

  // From a menu, the sidebar or the editor in front.
  async function selected(target: unknown): Promise<HistoryItem | undefined> {
    if (target && !(target instanceof Uri)) {
      const { remote, ref, savedKey } = target as ExplorerFile;
      const { home } = remote;
      if (savedKey) return { home, ref, key: savedKey };
      const { key } = await takingItsTime(api.open(home, ref));
      return { home, ref, key };
    }

    const uri: Uri | undefined =
      target instanceof Uri ? target : window.activeTextEditor?.document.uri;
    if (!uri) return;
    // An older version that is on the screen belongs to the same item.
    const draft = lookup(
      uri.scheme === "spook-saved"
        ? uri.with({ scheme: "spook", query: "" })
        : uri,
    );
    return draft && !draft.isNew ? historyItem(draft) : undefined;
  }

  // Also has what is not in the sidebar any more.
  async function chooseItem() {
    const home = (current() ?? away())?.home;
    if (!home) {
      void window.showInformationMessage(
        t("Connect to a Home Assistant home first."),
      );
      return;
    }
    const items = await keeper.items(home);
    if (!items.length) return tellNothing();

    items.sort((left, right) => right.newest.at - left.newest.at);
    const choice = await window.showQuickPick(
      items.map(({ item, newest }) => ({
        label: itemName(newest, item),
        description: `${t(item.ref.kind)} · ${item.ref.id}`,
        detail: [ended(newest) && originText(newest), agoText(newest.at)]
          .filter(Boolean)
          .join(" · "),
        item,
      })),
      {
        title: `${t("Earlier Versions")} · ${homeName(home)}`,
        placeHolder: t("Select an item to see its earlier versions."),
        matchOnDescription: true,
        matchOnDetail: true,
      },
    );
    return choice?.item;
  }

  async function tellOff() {
    const choice = await window.showInformationMessage(
      t("Spook keeps no earlier versions, because that is off in Settings."),
      t("Open Settings"),
    );
    if (choice)
      await commands.executeCommand(
        "workbench.action.openSettings",
        "spook.drafts.undoSave",
      );
  }

  function tellNothing() {
    void window.showInformationMessage(
      keeper.lasting
        ? t(
            "There are no earlier versions here yet. Spook keeps one for every save from this computer.",
          )
        : t(
            "There are no earlier versions here yet. In this window, Spook keeps them as long as the tab of the item is open.",
          ),
    );
  }

  async function readNow({ home, ref, key }: HistoryItem): Promise<Now> {
    if (current()?.home !== home) return { state: "away" };
    try {
      const item = await takingItsTime(api.open(home, ref));
      return item.key === key ? { state: "saved", item } : { state: "gone" };
    } catch (error) {
      return { state: accessIssue(error) ? "gone" : "unreadable" };
    }
  }

  function placeHolder({ state }: Now, tab: boolean) {
    if (state === "saved")
      return t("Select a version to compare it with what Home Assistant has.");
    if (state === "gone")
      return t(
        "Home Assistant has no such item that Spook can edit. Select a version to open it as a new draft.",
      );
    const reason =
      state === "away"
        ? t("Not connected to this home.")
        : t("Could not read this item from Home Assistant.");
    return `${reason} ${
      tab
        ? t("Select a version to compare it with your draft.")
        : t("Select a version to read it.")
    }`;
  }

  async function read(item: HistoryItem, { text }: Version) {
    const uri = await files.sourceUri(item.home, item.ref, item.key);
    await window.showTextDocument(files.originalComparison(uri, text), {
      preview: true,
    });
  }

  // The list tells about the version of now as well, when it knows another one.
  async function missing(item: HistoryItem, versions: Version[], now: Now) {
    const tab = openTab(item);
    if (now.state !== "saved" || (tab && lookup(tab.uri)?.unanswered)) return;

    const [{ revision, text }] = versions;
    if (revision === now.item.revision && !ended(versions[0])) return;
    await keeper.changed(item, {
      before: { revision, text },
      now: now.item,
      told: false,
    });
    return keeper.list(item);
  }

  async function show(item: HistoryItem) {
    let { versions, unreadable } = await keeper.list(item);
    if (!versions.length) {
      if (!unreadable) return tellNothing();
      void window.showWarningMessage(
        t("Could not read the earlier versions of {0}.", item.ref.id),
      );
      return;
    }

    const valid = sameVisit();
    const remote = current();
    const now = await readNow(item);
    const more = await missing(item, versions, now);
    if (more?.versions.length) ({ versions, unreadable } = more);
    const saved = now.state === "saved" ? now.item : undefined;
    const tab = openTab(item);
    const choice = await window.showQuickPick(
      versionRows(versions, saved?.revision),
      {
        title: `${t("Earlier Versions")} · ${itemName(versions[0], item)} · ${homeName(item.home)}`,
        placeHolder: [
          placeHolder(now, !!tab),
          unreadable && t("Some versions could not be read."),
        ]
          .filter(Boolean)
          .join(" "),
        matchOnDescription: true,
        matchOnDetail: true,
      },
    );
    const version = choice?.version;
    if (!version) return;
    // What was read before a lost connection is not what is there now.
    if (!valid() || current() !== remote)
      throw new Error(t("The connection changed. Try again."));

    if (now.state === "gone")
      return deleted.openAsNew(
        item.home,
        item.ref.kind,
        version.text,
        itemName(version, item),
      );
    if (!saved && !tab) return read(item, version);

    await putBack.review({
      uri: tab?.uri ?? (await files.sourceUri(item.home, item.ref, item.key)),
      item,
      text: version.text,
      name: momentText(version.at),
      saved,
      draft: tab,
      async open() {
        const open = openTab(item);
        const home = current();
        if (open || home?.home !== item.home) return open;
        return openDraft(home, item.ref, item.key);
      },
    });
  }

  return commands.registerCommand(
    "spook.earlierVersions",
    async (target?: unknown) => {
      try {
        if (!keeper.enabled()) return await tellOff();
        const item = (await selected(target)) ?? (await chooseItem());
        if (item) await show(item);
      } catch (error) {
        showFailure(error, t("Could not show earlier versions."));
      }
    },
  );
}
