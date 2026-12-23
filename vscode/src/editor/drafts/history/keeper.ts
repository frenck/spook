import { window, workspace } from "vscode";
import { t } from "../../../i18n.ts";
import { parseDraft, render, type ManagedDocument } from "../draft.ts";
import { changesBetween, configName } from "./changes.ts";
import {
  withoutRepeats,
  type HistoryItem,
  type Version,
  type VersionStore,
} from "./versions.ts";

const setting = "drafts.undoSave";
// Saving only comments gives the same revision again. Look this far back for
// the version from before that.
const nearby = 10;

export type Saved = {
  text: string;
  revision: string;
  config: ManagedDocument["config"];
  // What Home Assistant had right before. A new item has nothing.
  before?: ManagedDocument;
};

export type VersionKeeper = ReturnType<typeof versionKeeper>;

// Remembers what was saved. Nothing waits for it, and nothing fails with it.
export function versionKeeper(store: VersionStore) {
  let queue: Promise<unknown> = Promise.resolve();
  let account: { home: string; id: string } | undefined;

  function enabled() {
    return workspace.getConfiguration("spook").get(setting, true);
  }

  // One at a time, so each save finds the version of the one before it.
  function run<T>(work: () => Promise<T>) {
    const result = queue.then(work);
    queue = result.catch(() => undefined);
    return result;
  }

  function signIn() {
    const { home, id } = account ?? {};
    if (!home || !id || !enabled()) return;
    void run(() => store.signedIn(home, id)).catch(() => undefined);
  }

  // Also when it was turned off while this window was closed.
  if (!enabled()) void run(store.clear).catch(() => undefined);

  const settings = workspace.onDidChangeConfiguration((event) => {
    if (!event.affectsConfiguration("spook." + setting)) return;
    if (enabled()) return signIn();
    void run(store.clear).catch(() =>
      window.showWarningMessage(
        t("Could not delete all earlier versions from this device."),
      ),
    );
  });

  // What changed since a version that was kept, when that can be read.
  function changesSince(
    { text }: Version,
    { config }: ManagedDocument,
    { ref }: HistoryItem,
  ) {
    try {
      return changesBetween(parseDraft(text, ref.kind), config);
    } catch {
      return undefined;
    }
  }

  // Something else can have changed the item since the newest known version.
  function missed(
    item: HistoryItem,
    newest: Version | undefined,
    before: ManagedDocument,
    at: number,
  ): Version | undefined {
    if (newest?.revision === before.revision) return;

    const found = {
      at,
      text: render(before.config),
      revision: before.revision,
      name: configName(before.config, item.ref.kind),
    };
    if (!newest) return { ...found, origin: "before" };

    const changes = changesSince(newest, before, item);
    if (changes?.length) return { ...found, origin: "outside", changes };
    // The same item, unless it was deleted here and is back.
    if (changes && newest.origin !== "deleted") return;
    return { ...found, origin: "outside" };
  }

  return {
    enabled,
    lasting: store.lasting,
    signedIn(home: string, id: string) {
      account = { home, id };
      signIn();
    },

    saved(item: HistoryItem, { text, revision, config, before }: Saved) {
      const at = Date.now();
      return run(async () => {
        if (!enabled()) return false;
        const { versions } = await store.list(item, 1);
        const found = before && missed(item, versions[0], before, at - 1);
        const latest = found ?? versions[0];
        const added = found ? [found] : [];

        if (latest?.text !== text || latest.origin === "deleted")
          added.push({
            at,
            text,
            revision,
            origin: "saved",
            name: configName(config, item.ref.kind),
            ...(before && { changes: changesBetween(before.config, config) }),
          });
        return !added.length || store.add(item, added);
      }).catch(() => false);
    },

    deleted(
      item: HistoryItem,
      version: Pick<Version, "text" | "revision" | "name">,
    ) {
      const at = Date.now();
      return run(async () =>
        enabled()
          ? store.add(item, [{ ...version, at, origin: "deleted" }])
          : false,
      ).catch(() => false);
    },

    // The version before the last save here, as long as that save is still
    // what the draft is based on.
    previous(item: HistoryItem, revision: string) {
      return run(async () => {
        if (!enabled()) return;
        const {
          versions: [newest],
        } = await store.list(item, 1);
        if (newest?.origin !== "saved" || newest.revision !== revision) return;

        const { versions } = await store.list(item, nearby);
        return versions.find((version) => version.revision !== revision);
      }).catch(() => undefined);
    },

    list(item: HistoryItem) {
      return run(async () => {
        const { versions, unreadable } = await store.list(item);
        return { versions: withoutRepeats(versions), unreadable };
      });
    },
    items: (home: string) => run(() => store.items(home)),
    drop: (item: HistoryItem) =>
      run(() => store.drop(item)).catch(() => undefined),
    // Another account, or no account at all. Fails when it can still be read.
    forget(home: string) {
      if (account?.home === home) account = undefined;
      return run(() => store.forget(home));
    },
    // Somebody signed out or chose another home. Versions in memory go then,
    // whoever has them on disk signs out with `forget`.
    leave(home?: string) {
      if (account?.home === home) account = undefined;
      if (store.leave) void run(store.leave);
    },
    dispose: () => settings.dispose(),
  };
}
