import {
  type HistoryItem,
  type Limits,
  memoryLimits,
  overLimit,
  type Version,
  versionLimit,
  type VersionStore,
} from "./versions.ts";

function address({ home, ref, key }: HistoryItem) {
  return JSON.stringify([home, ref.kind, key]);
}

// For a browser, Studio Code Server and a remote machine: nothing is written
// down there, so versions last as long as the tab of their item.
export function memoryVersions(limits: Limits = memoryLimits): VersionStore {
  const items = new Map<string, { item: HistoryItem; versions: Version[] }>();
  const accounts = new Map<string, string>();

  function forget(home: string) {
    for (const [key, { item }] of items)
      if (item.home === home) items.delete(key);
  }

  function trim() {
    const entries = Array.from(items, ([item, { versions }]) =>
      versions.map((version) => ({
        item,
        at: version.at,
        // A character takes two bytes at most.
        size: version.text.length * 2,
        version,
      })),
    ).flat();
    for (const { item, version } of overLimit(entries, limits)) {
      const { versions } = items.get(item)!;
      versions.splice(versions.indexOf(version), 1);
      if (!versions.length) items.delete(item);
    }
  }

  return {
    lasting: false,
    async signedIn(home, account) {
      const known = accounts.get(home);
      if (known !== undefined && known !== account) forget(home);
      accounts.set(home, account);
    },
    async add(item, versions) {
      const key = address(item);
      const known = items.get(key)?.versions ?? [];
      items.set(key, {
        item,
        versions: [...versions, ...known].sort((a, b) => b.at - a.at),
      });
      trim();
      return items.has(key);
    },
    async list(item, limit = versionLimit) {
      const versions = items.get(address(item))?.versions ?? [];
      return { versions: versions.slice(0, limit), unreadable: 0 };
    },
    async items(home) {
      return Array.from(items.values())
        .filter(({ item }) => item.home === home)
        .map(({ item, versions }) => ({ item, newest: versions[0] }));
    },
    async drop(item) {
      items.delete(address(item));
    },
    async forget(home) {
      accounts.delete(home);
      forget(home);
    },
    async leave() {
      items.clear();
    },
    async clear() {
      items.clear();
    },
  };
}
