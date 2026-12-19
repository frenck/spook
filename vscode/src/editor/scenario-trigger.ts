import { mapping } from "./action-catalog.ts";
import { triggerItems } from "./dry-run.ts";

function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (!mapping(value)) return JSON.stringify(value);
  return (
    "{" +
    Object.keys(value)
      .sort()
      .map((key) => JSON.stringify(key) + ":" + canonical(value[key]))
      .join(",") +
    "}"
  );
}

async function fingerprint(trigger: Record<string, unknown>) {
  // The display alias may change. Nested aliases can be part of event data.
  const { alias, ...settings } = trigger;
  const bytes = new TextEncoder().encode(canonical(settings));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export async function triggerFingerprints(
  config: Record<string, unknown>,
): Promise<Map<number, string>> {
  const result = new Map<number, string>();
  if ("trigger" in config && "triggers" in config) return result;
  const hashes = await Promise.all(
    triggerItems(config).map((item) => {
      if (
        !mapping(item) ||
        ("enabled" in item && item.enabled !== true) ||
        typeof (item.trigger ?? item.platform) !== "string"
      )
        return;
      return fingerprint(item);
    }),
  );

  // Never pick one of two indistinguishable triggers by position.
  const seen = new Map<string, number>();
  hashes.forEach((hash, index) => {
    if (!hash) return;
    const previous = seen.get(hash);
    if (previous !== undefined) {
      result.delete(previous);
      return;
    }
    seen.set(hash, index);
    result.set(index, hash);
  });
  return result;
}
