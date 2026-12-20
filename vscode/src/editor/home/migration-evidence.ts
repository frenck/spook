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
      domains.add(domain);
  }
  return domains;
}
