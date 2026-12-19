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

  async function list(
    open: { draft: Draft; dirty: boolean; text?: string }[],
    cache?: Map<string, LocalDraft | null>,
    home?: string,
  ) {
    await pending;
    const keys = state.keys();
    const addresses = [recoveryPrefix, tabPrefix].flatMap((prefix) =>
      keys
        .filter((key) => key.startsWith(prefix))
        .flatMap((key) => state.get<TabAddress>(key) ?? [])
        .filter((entry) => home === undefined || entry.home === home),
    );
    // If cleanup failed after creation, the original provisional snapshot
    // must not take over the tab now pointing at the registered document.
    const registered = new Set(
      addresses
        .filter((entry) => !entry.key.startsWith("new:"))
        .map((entry) => entry.uri),
    );
    const active = addresses.filter(
      (entry) => !entry.key.startsWith("new:") || !registered.has(entry.uri),
    );
    return localDrafts(
      active,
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

  return { persist, read, tab, remember, forget, list, remove };
}
