import type { ExtensionContext } from "vscode";

import type { JoinedHomes } from "../../connection/joined.ts";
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

type Forgotten = { forgotten: true };

const tabPrefix = "spook.tab.";
const recoveryPrefix = "spook.recovery.";
const namespaceKey = "spook.draftNamespace";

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

// Without this, an older Spook looks for the copy in a place that all workspaces
// share. Going back to that version would hide the draft, or show one of
// another workspace.
function scoped(address: TabAddress) {
  return { ...address, scoped: true };
}

// Keeps the drafts of this workspace over a restart. The keychain has the YAML.
// The workspace state only has addresses: a recovery record for each draft with
// a copy in the keychain, and one for each tab that VS Code can bring back.
export class RecoveryStore {
  private readonly state: Storage["workspaceState"];
  private readonly secrets: Storage["secrets"];
  private readonly joined: JoinedHomes;
  // All workspaces share one keychain. This says which copies are of this one.
  private namespace: string | undefined;
  // Each write waits for the one before, so slow storage cannot bring back an
  // older draft after a save. Never fails, or nothing could be written anymore.
  private pending: Promise<unknown> = Promise.resolve();

  // The drafts that could not go along with their home.
  readonly moved: Promise<TabAddress[]>;

  constructor({ workspaceState, secrets }: Storage, joined: JoinedHomes = {}) {
    this.state = workspaceState;
    this.secrets = secrets;
    this.joined = joined;
    this.namespace = workspaceState.get<string>(namespaceKey);
    this.moved = Object.keys(joined).length
      ? this.enqueue(() => this.moveJoined())
      : Promise.resolve([]);
  }

  persist(address: TabAddress, draft: Draft) {
    const snapshot = draft.recovery;
    return this.enqueue(async () => {
      const id = await identity(address.home, address.ref.kind, address.key);
      await this.write(id, address, snapshot);
    });
  }

  // A tab can close and reopen while a save is in flight. Compare inside
  // the write queue so a later edit or discard always wins.
  persistIfUnchanged(
    address: TabAddress,
    draft: Draft,
    expected: Snapshot,
    current: () => boolean,
  ) {
    const snapshot = draft.recovery;
    return this.enqueue(async () => {
      if (
        draft.home !== address.home ||
        draft.kind !== address.ref.kind ||
        draft.key !== address.key ||
        !current()
      )
        return false;
      const id = await identity(address.home, address.ref.kind, address.key);
      const stored = readSnapshot(await this.raw(id));
      if (!stored || !sameSnapshot(stored, expected) || !current())
        return false;
      return this.write(id, address, snapshot, current);
    });
  }

  async read(id: string) {
    await this.pending;
    return readSnapshot(await this.raw(id));
  }

  tab(key: string) {
    return this.state.get<TabAddress>(tabPrefix + key);
  }

  // A mounted filename can be reused at once, before the tab that had it is
  // forgotten.
  async restorableTab(key: string) {
    await this.pending;
    return this.tab(key);
  }

  remember(key: string, address: TabAddress) {
    return this.enqueue(async () => {
      await this.state.update(tabPrefix + key, scoped(address));
    });
  }

  forget(key: string) {
    return this.enqueue(async () => {
      if (this.tab(key)) await this.state.update(tabPrefix + key, undefined);
    });
  }

  // Account changes must also protect previous revisions and damaged copies.
  // Presence is sufficient here. Never deserialize the draft for this check.
  async hasDrafts(home?: string) {
    await this.pending;
    const seen = new Set<string>();
    for (const { home: owner, ref, key } of this.addresses(home)) {
      try {
        const id = await identity(owner, ref.kind, key);
        if (seen.has(id)) continue;
        seen.add(id);
        if ((await this.raw(id)) !== undefined) return true;
      } catch {
        // What cannot be read can still be a draft.
        return true;
      }
    }
    return false;
  }

  async copies(
    home: string,
    current: () => boolean,
    include: (address: TabAddress) => boolean,
  ) {
    await this.pending;
    const results: {
      local: LocalDraft;
      text?: string;
      snapshot?: Snapshot;
    }[] = [];
    if (!home || !current()) return results;

    // A draft can have both a recovery record and the address of its tab.
    const seen = new Set<string>();
    const addresses = this.addresses(home).filter(include);
    for (let i = 0; i < addresses.length; i += recoveryBatchSize) {
      if (!current()) return [];
      const batch = addresses.slice(i, i + recoveryBatchSize);
      const ids = await Promise.all(
        batch.map(({ ref, key }) => identity(home, ref.kind, key)),
      );
      // Deduplicate in this order, before reads can complete out of order.
      const entries = await Promise.all(
        batch.map(async ({ ref, key }, index) => {
          const id = ids[index];
          if (seen.has(id)) return;
          seen.add(id);
          const local = { home, ref, key, id, dirty: false };
          try {
            await this.pending;
            if (!current()) return;
            const snapshot = readSnapshot(await this.raw(id));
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

  async dashboardCopies(
    home: string,
    skip: ReadonlySet<string>,
    current: () => boolean,
  ): Promise<Map<string, string | undefined>> {
    const dashboards = await this.copies(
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

  async list(
    open: OpenDraft[],
    cache?: Map<string, LocalDraft | null>,
    home?: string,
    missing?: LocalDraft[],
  ) {
    await this.pending;
    return localDrafts(
      this.addresses(home),
      home === undefined
        ? open
        : open.filter(({ draft }) => draft.home === home),
      (id) => this.raw(id, missing),
      cache,
    );
  }

  forgetMissing(entry: LocalDraft, current = () => true) {
    return this.enqueue(async () => {
      const { id, home, ref, key } = entry;
      const record = this.state.get<TabAddress | Forgotten>(
        recoveryPrefix + id,
      );
      if (
        !record ||
        "forgotten" in record ||
        record.home !== home ||
        record.key !== key ||
        record.ref.kind !== ref.kind ||
        record.ref.id !== ref.id ||
        (await identity(home, ref.kind, key)) !== id ||
        (await this.copy(id)) !== undefined
      )
        return false;

      // Another window can have saved this draft during that first look. The
      // marker would hide it, so look again right before writing.
      if ((await this.copy(id)) !== undefined || !current()) return false;
      await this.state.update(recoveryPrefix + id, { forgotten: true });
      return true;
    });
  }

  remove(id: string) {
    return this.enqueue(() => this.clear(id));
  }

  // For a copy that went to another address. What was kept here since then is
  // newer than that, so it stays.
  removeIfUnchanged(
    id: string,
    expected: Snapshot | undefined,
    current: () => boolean,
  ) {
    return this.enqueue(async () => {
      const stored = readSnapshot(await this.raw(id));
      if (stored && !(expected && sameSnapshot(stored, expected))) return false;
      if (!current()) return false;
      await this.clear(id);
      return true;
    });
  }

  private enqueue<T>(operation: () => Promise<T>) {
    const write = this.pending.then(operation);
    this.pending = write.catch(() => undefined); // The caller gets the error.
    return write;
  }

  private secretKey(id: string) {
    return `spook.draft.${this.namespace}.${id}`;
  }

  private async copy(id: string) {
    return this.namespace ? this.secrets.get(this.secretKey(id)) : undefined;
  }

  private async raw(id: string, missing?: LocalDraft[]) {
    const record = this.state.get<TabAddress | Forgotten>(recoveryPrefix + id);
    // A keychain can become available again after the user forgot a draft.
    // Only a new local edit may replace this marker with a recovery address.
    if (record && "forgotten" in record) return;

    const copy = await this.copy(id);
    // Only a recovery record promises a copy. A tab alone does not.
    if (copy !== undefined || !record) return copy;

    const { home, ref, key } = record;
    missing?.push({ home, ref, key, id, dirty: false });
    throw new Error(
      t(
        "The local recovery copy is missing. Use Spook: Open Local Draft… to review it.",
      ),
    );
  }

  private async write(
    id: string,
    address: TabAddress,
    snapshot: Snapshot | undefined,
    current?: () => boolean,
  ) {
    if (!snapshot) {
      await this.clear(id);
      return true;
    }
    await this.needNamespace();
    if (current && !current()) return false;
    await this.secrets.store(this.secretKey(id), JSON.stringify(snapshot));
    await this.record(id, address);
    return true;
  }

  private async clear(id: string) {
    if (this.namespace) await this.secrets.delete(this.secretKey(id));
    await this.state.update(recoveryPrefix + id, undefined);
  }

  private async record(id: string, address: TabAddress) {
    await this.state.update(recoveryPrefix + id, scoped(address));
  }

  private async needNamespace() {
    if (this.namespace) return;
    const value = crypto.randomUUID();
    await this.state.update(namespaceKey, value);
    this.namespace = value;
  }

  private addresses(home?: string) {
    const keys = this.state.keys();
    const entries = [recoveryPrefix, tabPrefix].flatMap((prefix) =>
      keys
        .filter((key) => key.startsWith(prefix))
        .flatMap((key) => {
          const record = this.state.get<TabAddress | Forgotten>(key);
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

  private ofJoinedHomes(prefix: string) {
    return this.state.keys().flatMap((name) => {
      if (!name.startsWith(prefix)) return [];
      const entry = this.state.get<TabAddress | Forgotten>(name);
      if (!entry || !("home" in entry)) return [];

      const home = this.joined[entry.home];
      return home ? [{ name, entry, home }] : [];
    });
  }

  // Drafts of a home that goes on under another key go along, before anything
  // reads them. When both have a draft of the same item, the other one stays
  // where it is. It is still a local change, of the home by its old address.
  private async moveJoined() {
    const left: TabAddress[] = [];
    const staying = new Set<string>();
    for (const { entry, home } of this.ofJoinedHomes(recoveryPrefix)) {
      const { ref, key } = entry;
      const old = await identity(entry.home, ref.kind, key);
      const id = await identity(home, ref.kind, key);
      try {
        const copy = await this.raw(old);
        const there = await this.raw(id);
        if (copy === undefined) continue;
        if (there !== undefined && there !== copy) {
          staying.add(old);
          left.push(entry);
          continue;
        }
        // Never let go of the old copy before the new one can be read.
        await this.secrets.store(this.secretKey(id), copy);
        if ((await this.copy(id)) !== copy)
          throw new Error("The copy was not stored");
        await this.record(id, { ...entry, home });
        await this.state.update(recoveryPrefix + old, undefined);
        await this.secrets.delete(this.secretKey(old));
      } catch {
        // It is still there, and the next start tries again.
        staying.add(old);
      }
    }
    for (const { name, entry, home } of this.ofJoinedHomes(tabPrefix))
      if (!staying.has(await identity(entry.home, entry.ref.kind, entry.key)))
        await this.state.update(name, scoped({ ...entry, home }));
    return left;
  }
}
