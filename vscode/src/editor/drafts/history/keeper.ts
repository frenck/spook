import { window, workspace } from "vscode";

import { t } from "../../../i18n.ts";
import { type ManagedDocument, parseDraft, render } from "../draft.ts";
import { type Authorship, writerSince } from "../written.ts";
import { changesBetween, configName } from "./changes.ts";
import {
  ended,
  type HistoryItem,
  sameMoment,
  type Version,
  type VersionStore,
  withoutRepeats,
} from "./versions.ts";

const setting = "drafts.undoSave";
// Saving only comments gives the same revision again. Look this far back for
// the version from before that.
const nearby = 10;

export type SavedVersion = {
  text: string;
  revision: string;
  config: ManagedDocument["config"];
  // What Home Assistant had right before. A new item has nothing.
  before?: ManagedDocument;
};

// A version of Home Assistant that was read here.
type ReadVersion = {
  text: string;
  revision: string;
  config: ManagedDocument["config"];
  written?: Authorship;
};

type Elsewhere = {
  // What this window had. Without a text, it only knows which version it was.
  before: { revision: string; text?: string };
  // Not there when there is no telling whose version it is.
  now?: ManagedDocument;
  // Home Assistant told about it when it happened.
  told: boolean;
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

  function parsed(text: string, { ref }: HistoryItem) {
    try {
      return parseDraft(text, ref.kind);
    } catch {
      return undefined;
    }
  }

  function document({
    config,
    revision,
    written,
  }: ManagedDocument): ReadVersion {
    return { text: render(config), revision, config, written };
  }

  // What was read of the item, when that is another version than the newest one
  // here. Something else changed it then.
  function missed(
    item: HistoryItem,
    newest: Version | undefined,
    { text, revision, config, written }: ReadVersion,
    at: number,
    // Another revision with the same content as the newest one.
    same?: string,
  ): Version | undefined {
    if (newest?.revision === revision && newest.origin !== "deleted") return;

    const version = {
      at,
      text,
      revision,
      name: configName(config, item.ref.kind),
    };
    if (!newest) return { ...version, origin: "before" };

    // Only there when the version that was kept can be read.
    const old = parsed(newest.text, item);
    const changes = old && changesBetween(old, config);
    // The same item, unless it was gone and is back.
    if (changes && !changes.length && !ended(newest)) return;

    const by = writerSince({ written }, newest.revision, same);
    return {
      ...version,
      origin: "outside",
      ...(changes?.length && { changes }),
      ...(by && { by }),
    };
  }

  // The newest versions, as the list shows them.
  async function recent(item: HistoryItem) {
    return withoutRepeats((await store.list(item, nearby)).versions);
  }

  // Another window can have seen this save before its answer came in.
  function noticedAlready(
    [newest, ...older]: Version[],
    revision: string,
    before: ManagedDocument,
    at: number,
  ) {
    return (
      newest?.origin === "outside" &&
      newest.revision === revision &&
      at - newest.at < sameMoment &&
      older.some((version) => version.revision === before.revision)
    );
  }

  return {
    enabled,
    lasting: store.lasting,
    signedIn(home: string, id: string) {
      account = { home, id };
      signIn();
    },

    saved(item: HistoryItem, { text, revision, config, before }: SavedVersion) {
      const at = Date.now();
      return run(async () => {
        if (!enabled()) return false;
        const versions = await recent(item);
        const found: Version | undefined =
          before && !noticedAlready(versions, revision, before, at)
            ? missed(item, versions[0], document(before), at - 1)
            : undefined;
        const latest = found ?? versions[0];
        const added: Version[] = found ? [{ ...found, found: true }] : [];

        // Text that was only noticed so far was not saved here before.
        if (latest?.text !== text || latest.origin !== "saved")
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

    // Home Assistant has another version than the one that was read here. Both
    // belong in the list, unless they are in there already.
    changed(item: HistoryItem, { before, now, told }: Elsewhere) {
      const at = Date.now();
      return run(async () => {
        if (!enabled()) return false;
        const versions = await recent(item);
        const newest: Version | undefined = versions[0];
        const kept = versions.some(
          ({ revision }) => revision === before.revision,
        );
        // Another window on this computer can have been first.
        if (
          now &&
          newest?.revision === now.revision &&
          newest.origin !== "deleted" &&
          (kept || at - newest.at < sameMoment)
        )
          return true;

        const config =
          before.text === undefined ? undefined : parsed(before.text, item);
        // A new name for a dashboard makes a new version of the same content.
        if (now && config && !changesBetween(config, now.config).length)
          return true;

        const added: Version[] = [];
        if (!kept && config) {
          const { revision, text = "" } = before;
          const found = missed(
            item,
            newest,
            { text, revision, config },
            at - 1,
          );
          if (found) added.push({ ...found, found: true });
        }

        const seen = kept || !!config;
        const found =
          now &&
          missed(
            item,
            added[0] ?? newest,
            document(now),
            at,
            kept ? undefined : before.revision,
          );
        if (found) {
          const { changes, ...version } = found;
          added.push({
            ...version,
            origin: "outside",
            ...(seen ? changes && { changes } : { unseen: true }),
            ...(!told && { found: true }),
          });
        }
        return !added.length || store.add(item, added);
      }).catch(() => false);
    },

    // The last version that was read of an item that cannot be opened now.
    gone(
      item: HistoryItem,
      version: Pick<Version, "text" | "revision" | "name">,
      origin: "gone" | "replaced",
      told: boolean,
    ) {
      const at = Date.now();
      return run(async () => {
        if (!enabled()) return false;
        const [newest] = await recent(item);
        if (newest && ended(newest) && newest.revision === version.revision)
          return true;
        return store.add(item, [
          { ...version, at, origin, ...(!told && { found: true }) },
        ]);
      }).catch(() => false);
    },

    // The version before the last save here, as long as that save is still
    // what the draft is based on.
    previous(item: HistoryItem, revision: string) {
      return run(async () => {
        if (!enabled()) return;
        const versions = await recent(item);
        const [newest] = versions;
        if (newest?.origin !== "saved" || newest.revision !== revision) return;

        return versions.find((version) => version.revision !== revision);
      }).catch(() => undefined);
    },

    // The text of a version that a draft does not have any more.
    find(item: HistoryItem, revision: string) {
      return run(async () => {
        if (!enabled()) return;
        const { versions } = await store.list(item);
        return versions.find((version) => version.revision === revision)?.text;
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
    // A sign-in was refused, maybe by another home. The next one tells.
    hide(home: string) {
      if (account?.home === home) account = undefined;
      return run(() => (store.hide ?? store.forget)(home));
    },
    // The person signed out or chose another home. Versions in memory go then.
    // The ones on disk go with `forget`.
    leave(home?: string) {
      if (account?.home === home) account = undefined;
      if (store.leave) void run(store.leave);
    },
    dispose() {
      settings.dispose();
    },
  };
}
