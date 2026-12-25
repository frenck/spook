import type { ExtensionContext } from "vscode";

import type { Joined } from "../../connection/joined.ts";
import { t } from "../../i18n.ts";
import { type Draft, identity, type Snapshot } from "./draft.ts";
import {
  type LocalDraft,
  localDrafts,
  type OpenDraft,
  readSnapshot,
  recoveryBatchSize,
  type TabAddress,
} from "./restore.ts";

type Storage = {
  workspaceState: Pick<
    ExtensionContext["workspaceState"],
    "keys" | "get" | "update"
  >;
  secrets: Pick<ExtensionContext["secrets"], "get" | "store" | "delete">;
};

const tabPrefix = "spook.tab.";
const recoveryPrefix = "spook.recovery.";
const namespaceKey = "spook.draftNamespace";
type Forgotten = { forgotten: true };
type Locator = TabAddress & { scoped?: true };

function sameSnapshot(stored: Snapshot, expected: Snapshot) {
  return (
    stored.text === expected.text &&
    stored.base === expected.base &&
    stored.revision === expected.revision &&
    stored.previous?.revision === expected.previous?.revision &&
    stored.previous?.text === expected.previous?.text &&
    stored.pendingCategory?.id === expected.pendingCategory?.id &&
    stored.pendingCategory?.name === expected.pendingCategory?.name
  );
}

export function recoveryStore(
  { workspaceState: state, secrets }: Storage,
  joined: Joined = {},
) {
  // SecretStorage is shared by workspaces. Only pre-upgrade locators in
  // this workspace can authorize a read of an old, unscoped secret.
  let namespace = state.get<string>(namespaceKey);
  const secretKey = (id: string) => `spook.draft.${namespace}.${id}`;
  function tab(key: string) {
    return state.get<Locator>(tabPrefix + key);
  }
  // Legacy tab keys can be mounted filenames. Index their identities at
  // most once per home, sharing the work between concurrent recovery reads.
  const oldTabs = new Map<string, string[]>();
  const indexed = new Map<string, Promise<void>>();
  const byId = new Map<string, string[]>();
  for (const key of state.keys()) {
    if (!key.startsWith(tabPrefix)) continue;
    const name = key.slice(tabPrefix.length);
    const entry = tab(name);
    if (!entry?.ref || entry.scoped) continue;
    const keys = oldTabs.get(entry.home) ?? [];
    keys.push(name);
    oldTabs.set(entry.home, keys);
  }

  async function index(keys: string[]) {
    for (const key of keys) {
      const entry = tab(key);
      if (!entry || entry.scoped) continue;
      const id = await identity(entry.home, entry.ref.kind, entry.key);
      const matches = byId.get(id) ?? [];
      matches.push(key);
      byId.set(id, matches);
    }
  }

  async function legacyTabs(id: string, home?: string) {
    for (const url of home ? [home] : oldTabs.keys()) {
      const keys = oldTabs.get(url);
      if (!keys) continue;
      if (!indexed.has(url)) indexed.set(url, index(keys));
      await indexed.get(url);
    }
    return (byId.get(id) ?? []).filter((key) => {
      const entry = tab(key);
      return entry && !entry.scoped;
    });
  }

  async function raw(
    id: string,
    home?: string,
    missing?: LocalDraft[],
    current?: () => boolean,
  ) {
    const locator = state.get<Locator | Forgotten>(recoveryPrefix + id);
    // A keychain can become available again after the user forgot a draft.
    // Only a new local edit may replace this marker with a recovery address.
    if (locator && "forgotten" in locator) return;
    if (locator?.scoped) {
      const value = namespace ? await secrets.get(secretKey(id)) : undefined;
      if (value !== undefined) return value;
      // Only a scoped recovery record promises a copy. A tab alone does not.
      const { home, ref, key } = locator;
      missing?.push({ home, ref, key, id, dirty: false });
      throw new Error(
        t(
          "The local recovery copy is missing. Use Spook: Open Local Draft… to review it.",
        ),
      );
    }
    const legacy = locator?.ref
      ? (await identity(locator.home, locator.ref.kind, locator.key)) === id
      : (await legacyTabs(id, home)).length > 0;
    // The search can be cancelled during the legacy identity lookup.
    if (current && !current()) return;
    if (legacy) return secrets.get("spook.draft." + id);
    return namespace ? secrets.get(secretKey(id)) : undefined;
  }

  // Another workspace may still rely on a legacy copy. Retire only our
  // locators, including tab-only records that could resurrect it on reload.
  async function retireTabs(
    id: string,
    home?: string,
    current?: () => boolean,
  ) {
    const keys = await legacyTabs(id, home);
    if (current && !current()) return false;
    for (const key of keys) {
      const entry = tab(key);
      if (entry)
        await state.update(tabPrefix + key, { ...entry, scoped: true });
    }
    return true;
  }

  async function clear(id: string, home?: string, current?: () => boolean) {
    if (!(await retireTabs(id, home, current))) return false;
    if (namespace) await secrets.delete(secretKey(id));
    await state.update(recoveryPrefix + id, undefined);
    return true;
  }

  // Serialize writes so slow storage cannot restore an older draft after a save.
  let pending: Promise<unknown> = Promise.resolve();
  function enqueue<T>(operation: () => Promise<T>) {
    const write = pending.then(operation);
    pending = write.catch(() => {});
    return write;
  }

  async function needNamespace() {
    if (namespace) return;
    const value = crypto.randomUUID();
    await state.update(namespaceKey, value);
    namespace = value;
  }

  async function write(
    id: string,
    address: TabAddress,
    snapshot: Snapshot | undefined,
    current?: () => boolean,
  ) {
    if (!snapshot) return clear(id, address.home, current);
    await needNamespace();
    if (current && !current()) return false;
    await secrets.store(secretKey(id), JSON.stringify(snapshot));
    await state.update(recoveryPrefix + id, { ...address, scoped: true });
    return true;
  }

  // Drafts of a home that goes on under another key go along, before anything
  // reads them. When both have a draft of the same item, the other one stays
  // where it is. It is still a local change, of the home by its old address.
  async function moveJoined() {
    const left: TabAddress[] = [];
    const placed = (prefix: string) =>
      state.keys().flatMap((name) => {
        if (!name.startsWith(prefix)) return [];
        const entry = state.get<Locator | Forgotten>(name);
        return entry && "home" in entry && joined[entry.home]
          ? [{ name, entry, home: joined[entry.home] }]
          : [];
      });

    // An old tab can be all that points at a copy.
    const oldTabs = placed(tabPrefix).filter(({ entry }) => !entry.scoped);
    const staying = new Set<string>();
    const done = new Set<string>();
    for (const { entry, home } of [...placed(recoveryPrefix), ...oldTabs]) {
      const { ref, key } = entry;
      const old = await identity(entry.home, ref.kind, key);
      const id = await identity(home, ref.kind, key);
      if (done.has(old)) continue;
      done.add(old);
      try {
        const copy = await raw(old, entry.home);
        const there = await raw(id, home);
        if (copy === undefined) continue;
        if (there !== undefined && there !== copy) {
          staying.add(old);
          left.push(entry);
          continue;
        }
        await needNamespace();
        // Never let go of the old copy before the new one can be read.
        await secrets.store(secretKey(id), copy);
        if ((await secrets.get(secretKey(id))) !== copy)
          throw new Error("The copy was not stored");
        await state.update(recoveryPrefix + id, {
          ...entry,
          home,
          scoped: true,
        });
        await state.update(recoveryPrefix + old, undefined);
        await secrets.delete(secretKey(old));
      } catch {
        // It is still there, and the next start tries again.
        staying.add(old);
      }
    }
    for (const { name, entry, home } of placed(tabPrefix))
      if (!staying.has(await identity(entry.home, entry.ref.kind, entry.key)))
        await state.update(name, { ...entry, home, scoped: true });
    return left;
  }
  const moved = Object.keys(joined).length
    ? enqueue(moveJoined)
    : Promise.resolve([]);

  function persist(address: TabAddress, draft: Draft) {
    const snapshot = draft.recovery;
    return enqueue(async () => {
      const id = await identity(address.home, address.ref.kind, address.key);
      await write(id, address, snapshot);
    });
  }

  // A tab can close and reopen while a save is in flight. Compare inside
  // the write queue so a later edit or discard always wins.
  function persistIfUnchanged(
    address: TabAddress,
    draft: Draft,
    expected: Snapshot,
    current: () => boolean,
  ): Promise<boolean> {
    const snapshot = draft.recovery;
    return enqueue(async () => {
      if (
        draft.home !== address.home ||
        draft.kind !== address.ref.kind ||
        draft.key !== address.key ||
        !current()
      )
        return false;
      const id = await identity(address.home, address.ref.kind, address.key);
      const stored = readSnapshot(await raw(id, address.home));
      if (!stored || !sameSnapshot(stored, expected) || !current())
        return false;
      return write(id, address, snapshot, current);
    });
  }

  async function read(id: string) {
    await pending;
    return readSnapshot(await raw(id));
  }

  // A directory change can immediately reopen a filename while the prior
  // address is still being migrated to a separate recovery locator.
  async function restorableTab(key: string) {
    await pending;
    return tab(key);
  }

  function remember(key: string, address: TabAddress) {
    // A mounted filename can be reused before forget finishes migrating
    // its old recovery address. Keep both tab updates in the same queue.
    return enqueue(async () => {
      const prior = tab(key);
      const legacy =
        prior &&
        !prior.scoped &&
        prior.home === address.home &&
        prior.ref.kind === address.ref.kind &&
        prior.key === address.key;
      await state.update(
        tabPrefix + key,
        legacy ? address : { ...address, scoped: true },
      );
    });
  }

  function forget(key: string) {
    return enqueue(async () => {
      const address = tab(key);
      if (!address) return;
      const id = await identity(address.home, address.ref.kind, address.key);
      if (
        !address.scoped &&
        !state.get(recoveryPrefix + id) &&
        (await secrets.get("spook.draft." + id)) !== undefined
      )
        await state.update(recoveryPrefix + id, address);
      if (tab(key)?.key === address.key)
        await state.update(tabPrefix + key, undefined);
    });
  }

  function activeAddresses(home?: string) {
    const keys = state.keys();
    const entries = [recoveryPrefix, tabPrefix].flatMap((prefix) =>
      keys
        .filter((key) => key.startsWith(prefix))
        .flatMap((key) => {
          const record = state.get<TabAddress | Forgotten>(key);
          return record && !("forgotten" in record) ? [record] : [];
        })
        .filter(
          (entry) =>
            (home === undefined || entry.home === home) &&
            typeof entry.key === "string",
        ),
    );
    // If cleanup failed after creation, the original provisional snapshot
    // must not take over the tab now pointing at the registered document.
    const registered = new Set(
      entries
        .filter((entry) => !entry.key.startsWith("new:"))
        .map((entry) => entry.uri),
    );
    return entries.filter(
      (entry) => !entry.key.startsWith("new:") || !registered.has(entry.uri),
    );
  }

  // Account changes must also protect previous revisions and damaged copies.
  // Presence is sufficient here. Never deserialize the draft for this check.
  async function hasDrafts(home?: string) {
    await pending;
    const seen = new Set<string>();
    for (const { home: owner, ref, key } of activeAddresses(home)) {
      try {
        const id = await identity(owner, ref.kind, key);
        if (seen.has(id)) continue;
        seen.add(id);
        if ((await raw(id, owner)) !== undefined) return true;
      } catch {
        return true;
      }
    }
    return false;
  }

  async function copies(
    home: string,
    current: () => boolean,
    include: (address: TabAddress) => boolean,
  ) {
    await pending;
    const results: {
      local: LocalDraft;
      text?: string;
      snapshot?: Snapshot;
    }[] = [];
    if (!home || !current()) return results;
    // A draft can have both a recovery locator and an older tab address.
    const seen = new Set<string>();
    const addresses = activeAddresses(home).filter(include);
    for (let i = 0; i < addresses.length; i += recoveryBatchSize) {
      if (!current()) return [];
      const batch = addresses.slice(i, i + recoveryBatchSize);
      const ids = await Promise.all(
        batch.map(({ ref, key }) => identity(home, ref.kind, key)),
      );
      // Deduplicate in locator order before reads can complete out of order.
      const entries = await Promise.all(
        batch.map(async ({ ref, key }, index) => {
          const id = ids[index];
          if (seen.has(id)) return;
          seen.add(id);
          const local = { home, ref, key, id, dirty: false };
          try {
            await pending;
            if (!current()) return;
            const snapshot = readSnapshot(
              await raw(id, home, undefined, current),
            );
            if (snapshot && snapshot.text !== snapshot.base)
              return { local, text: snapshot.text, snapshot };
          } catch {
            // An unreadable local edit still masks the saved document.
            return { local };
          }
        }),
      );
      for (const entry of entries) if (entry) results.push(entry);
    }
    return current() ? results : [];
  }

  async function dashboardCopies(
    home: string,
    skip: ReadonlySet<string>,
    current: () => boolean,
  ): Promise<Map<string, string | undefined>> {
    const dashboards = await copies(
      home,
      current,
      ({ ref, key }) =>
        ref?.kind === "dashboard" &&
        key === ref.id &&
        typeof key === "string" &&
        /^[a-z0-9_-]+$/.test(key) &&
        !skip.has(key),
    );
    return new Map(dashboards.map(({ local, text }) => [local.key, text]));
  }

  async function list(
    open: OpenDraft[],
    cache?: Map<string, LocalDraft | null>,
    home?: string,
    missing?: LocalDraft[],
  ) {
    await pending;
    return localDrafts(
      activeAddresses(home),
      home === undefined
        ? open
        : open.filter(({ draft }) => draft.home === home),
      (id) => raw(id, home, missing),
      cache,
    );
  }
  function forgetMissing(entry: LocalDraft, current = () => true) {
    return enqueue(async () => {
      const { id, home, ref, key } = entry;
      const record = state.get<Locator | Forgotten>(recoveryPrefix + id);
      if (
        !record ||
        "forgotten" in record ||
        !record.scoped ||
        record.home !== home ||
        record.key !== key ||
        record.ref.kind !== ref.kind ||
        record.ref.id !== ref.id ||
        (await identity(home, ref.kind, key)) !== id ||
        (namespace && (await secrets.get(secretKey(id))) !== undefined) ||
        !current()
      )
        return false;
      // Retire old tab locators without deleting any secret.
      if (
        !(await retireTabs(id, home, current)) ||
        (namespace && (await secrets.get(secretKey(id))) !== undefined) ||
        !current()
      )
        return false;
      await state.update(recoveryPrefix + id, { forgotten: true });
      return true;
    });
  }

  function remove(id: string) {
    return enqueue(async () => {
      await clear(id);
    });
  }

  // For a copy that went to another address. What was kept here since then is
  // newer than that, so it stays.
  function removeIfUnchanged(
    id: string,
    expected: Snapshot | undefined,
    current: () => boolean,
  ) {
    return enqueue(async () => {
      const stored = readSnapshot(await raw(id));
      if (stored && !(expected && sameSnapshot(stored, expected))) return false;
      if (!current()) return false;
      await clear(id);
      return true;
    });
  }

  return {
    // The drafts that could not go along with their home.
    moved,
    persist,
    persistIfUnchanged,
    read,
    tab,
    restorableTab,
    remember,
    forget,
    hasDrafts,
    list,
    remove,
    removeIfUnchanged,
    copies,
    dashboardCopies,
    forgetMissing,
  };
}
