import type { EditorClient } from "../../protocol/client.ts";
import { mapping } from "../../protocol/values.ts";

// A loaded import is evidence for its domain only. It cannot establish that
// any particular YAML block was imported. Recheck each time without passing
// local domain names to the home or retaining entry details.
export async function migrationEvidence(
  client: Pick<EditorClient, "request">,
): Promise<ReadonlySet<string> | undefined> {
  let entries: unknown;
  try {
    entries = await client.request("config_entries/get");
  } catch {
    return;
  }
  if (!Array.isArray(entries)) return;
  const domains = new Set<string>();
  for (const entry of entries) {
    const imported = importedDomain(entry);
    if (imported === undefined) return;
    if (imported) domains.add(imported);
  }
  return domains;
}

function importedDomain(entry: unknown) {
  if (!mapping(entry)) return;
  const { domain, source, state, disabled_by } = entry;
  if (
    typeof domain !== "string" ||
    !/^[a-z0-9_]+$/.test(domain) ||
    typeof source !== "string" ||
    !source ||
    typeof state !== "string" ||
    !state ||
    (disabled_by !== null && typeof disabled_by !== "string")
  )
    return;
  if (source === "import" && state === "loaded" && disabled_by === null)
    return domain;
  return null;
}

// Share one subscription among open files with obsolete YAML. Home Assistant
// sends a snapshot followed by individual entry changes. Keep only the IDs
// needed to handle multiple imports for one domain.
export function migrationImports(
  client: Pick<EditorClient, "request"> &
    Partial<Pick<EditorClient, "subscribe">>,
) {
  const listeners = new Set<() => void>();
  let stop: (() => void) | undefined;
  let domains: ReadonlySet<string> | undefined;
  let generation = 0;
  let fallback = !client.subscribe;
  function observeImports(notify: () => void) {
    listeners.add(notify);
    if (listeners.size === 1 && client.subscribe) {
      const session = ++generation;
      const entries = new Map<string, string>();
      fallback = false;
      const change = (event: unknown) => {
        if (session !== generation) return;
        if (!Array.isArray(event)) return unavailable();
        for (const row of event) {
          if (!mapping(row) || !mapping(row.entry)) return unavailable();
          const { entry_id: id } = row.entry;
          if (typeof id !== "string" || !id) return unavailable();
          if (row.type === "removed") entries.delete(id);
          else {
            if (
              row.type !== null &&
              row.type !== "added" &&
              row.type !== "updated"
            )
              return unavailable();
            const imported = importedDomain(row.entry);
            if (imported === undefined) return unavailable();
            if (imported) entries.set(id, imported);
            else entries.delete(id);
          }
        }
        const next = new Set(entries.values());
        if (
          next.size === (domains?.size ?? 0) &&
          [...next].every((domain) => domains?.has(domain))
        )
          return;
        domains = next;
        listeners.forEach((listener) => listener());
      };
      function unavailable() {
        if (session !== generation) return;
        generation++;
        entries.clear();
        stop?.();
        stop = undefined;
        fallback = true;
        domains = undefined;
        listeners.forEach((listener) => listener());
      }
      void client
        .subscribe("config_entries/subscribe", {}, change)
        .then((unsubscribe) => {
          if (session === generation) stop = unsubscribe;
          else unsubscribe();
        }, unavailable);
    }
    return () => {
      if (!listeners.delete(notify) || listeners.size) return;
      generation++;
      stop?.();
      stop = undefined;
      domains = undefined;
    };
  }
  return {
    observeImports,
    importedDomains: async () =>
      fallback || !listeners.size ? migrationEvidence(client) : domains,
  };
}
