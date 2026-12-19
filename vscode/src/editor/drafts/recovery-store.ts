import type { ExtensionContext } from "vscode";
import { identity, type Draft } from "./draft.ts";
import {
  localDrafts,
  readSnapshot,
  type TabAddress,
  type LocalDraft,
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
const secretKey = (id: string) => "spook.draft." + id;

export function recoveryStore({ workspaceState: state, secrets }: Storage) {
  // Serialize writes so slow storage cannot restore an older draft after a save.
  let pending = Promise.resolve();
  function persist(address: TabAddress, draft: Draft) {
    const snapshot = draft.recovery;
    const write = pending.then(async () => {
      const id = await identity(address.home, address.ref.kind, address.key);
      if (snapshot) {
        await secrets.store(secretKey(id), JSON.stringify(snapshot));
        // Mounted names can be deleted or reused. Keep a separate locator
        // for the original document until its local changes are resolved.
        await state.update(recoveryPrefix + id, address);
      } else {
        await secrets.delete(secretKey(id));
        await state.update(recoveryPrefix + id, undefined);
      }
    });
    pending = write.catch(() => {});
    return write;
  }

  async function read(id: string) {
    await pending;
    return readSnapshot(await secrets.get(secretKey(id)));
  }

  function tab(key: string) {
    return state.get<TabAddress>(tabPrefix + key);
  }

  function remember(key: string, address: TabAddress) {
    return state.update(tabPrefix + key, address);
  }

  async function forget(key: string) {
    await pending;
    const address = tab(key);
    if (!address) return;
    const id = await identity(address.home, address.ref.kind, address.key);
    // Older versions only recorded a tab address.
    if (
      !state.get(recoveryPrefix + id) &&
      (await secrets.get(secretKey(id))) !== undefined
    )
      await state.update(recoveryPrefix + id, address);
    if (tab(key)?.key === address.key)
      await state.update(tabPrefix + key, undefined);
  }

  function activeAddresses(home?: string) {
    const keys = state.keys();
    const entries = [recoveryPrefix, tabPrefix].flatMap((prefix) =>
      keys
        .filter((key) => key.startsWith(prefix))
        .flatMap((key) => state.get<TabAddress>(key) ?? [])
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

  async function copies(
    home: string,
    current: () => boolean,
    include: (address: TabAddress) => boolean,
  ) {
    await pending;
    const results: { local: LocalDraft; text?: string }[] = [];
    if (!home || !current()) return results;
    // A draft can have both a recovery locator and an older tab address.
    const seen = new Set<string>();
    for (const address of activeAddresses(home)) {
      if (!current()) return [];
      if (!include(address)) continue;
      const { ref, key } = address;
      const id = await identity(home, ref.kind, key);
      if (!current()) return [];
      if (seen.has(id)) continue;
      seen.add(id);
      const local = { home, ref, key, id, dirty: false };
      try {
        const snapshot = await read(id);
        if (snapshot && snapshot.text !== snapshot.base)
          results.push({ local, text: snapshot.text });
      } catch {
        // An unreadable local edit still masks the saved document.
        results.push({ local });
      }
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
    open: { draft: Draft; dirty: boolean; text?: string }[],
    cache?: Map<string, LocalDraft | null>,
    home?: string,
  ) {
    await pending;
    return localDrafts(
      activeAddresses(home),
      home === undefined
        ? open
        : open.filter(({ draft }) => draft.home === home),
      async (id) => secrets.get(secretKey(id)),
      cache,
    );
  }
  async function remove(id: string) {
    await pending;
    await secrets.delete(secretKey(id));
    await state.update(recoveryPrefix + id, undefined);
  }

  return {
    persist,
    read,
    tab,
    remember,
    forget,
    list,
    remove,
    copies,
    dashboardCopies,
  };
}
