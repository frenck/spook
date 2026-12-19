import { isMap, isScalar, parseDocument } from "yaml";

type KeyRange = { start: number; end: number };
export type SecretCatalog = {
  keys: Map<string, KeyRange & { path: string }>;
  incomplete: boolean;
};

// Only the top-level names and their source ranges leave the parser. YAML
// error messages, node objects and value previews can all contain secrets.
export function secretKeys(text: string): Map<string, KeyRange> | undefined {
  const doc = parseDocument(text, {
    schema: "failsafe",
    resolveKnownTags: false,
    logLevel: "silent",
    prettyErrors: false,
  });
  if (doc.errors.length || doc.warnings.length) return;
  const keys = new Map<string, KeyRange>();
  if (!doc.contents) return keys;
  if (!isMap(doc.contents) || doc.contents.tag) return;
  for (const { key } of doc.contents.items) {
    if (
      !isScalar(key) ||
      !key.range ||
      key.tag ||
      typeof key.value !== "string" ||
      !key.value.trim() ||
      /[\p{Cc}\p{Cf}]/u.test(key.value) ||
      key.type === "BLOCK_LITERAL" ||
      key.type === "BLOCK_FOLDED" ||
      key.value === "<<"
    )
      return;
    if (key.value === "logger") continue;
    keys.set(key.value, { start: key.range[0], end: key.range[1] });
  }
  return keys;
}

export async function secretCatalog(
  source: string,
  read: (path: string) => Promise<string | undefined>,
): Promise<SecretCatalog> {
  const keys: SecretCatalog["keys"] = new Map();
  const directories = source.split("/").slice(0, -1);
  // A broken nearer file makes inherited keys ambiguous. Do not silently
  // select a definition in a parent folder in that case.
  while (true) {
    const path = [...directories, "secrets.yaml"].join("/");
    try {
      const text = await read(path);
      if (text !== undefined) {
        const local = secretKeys(text);
        if (!local) return { keys, incomplete: true };
        for (const [name, range] of local)
          if (!keys.has(name)) keys.set(name, { path, ...range });
      }
    } catch {
      return { keys, incomplete: true };
    }
    if (!directories.length) return { keys, incomplete: false };
    directories.pop();
  }
}
