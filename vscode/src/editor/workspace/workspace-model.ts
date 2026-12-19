import type { DocumentRef } from "../drafts/draft.ts";
import { documentFilename } from "./explorer-model.ts";

export const folders = ["automations", "scripts", "dashboards"];
type WorkspaceFile = { ref: DocumentRef; key: string };

function validReference({ kind, id }: DocumentRef) {
  if (typeof id !== "string") return false;
  switch (kind) {
    case "automation":
      return /^automation\.[a-z0-9_]+$/.test(id);
    case "script":
      return /^script\.[a-z0-9_]+$/.test(id);
    case "dashboard":
      return /^[a-z0-9_-]+$/.test(id);
    default:
      return false;
  }
}

export function filePath(ref: DocumentRef): string {
  if (!validReference(ref))
    throw new Error("Invalid Home Assistant document reference.");
  return `/${ref.kind}s/${documentFilename(ref)}`;
}

export class WorkspaceIndex {
  private readonly files = new Map<string, WorkspaceFile>();
  private readonly directories = new Map<string, string[]>();

  constructor(raw: unknown) {
    if (!Array.isArray(raw))
      throw new Error("Home Assistant did not return a file list.");
    this.directories.set("/", folders);
    for (const folder of folders) this.directories.set("/" + folder, []);

    // A storage key is opaque. It identifies a draft, never a path segment.
    const identities = new Set<string>();
    for (const item of raw) {
      if (typeof item?.key !== "string" || !item.key.trim())
        throw new Error("Missing Home Assistant document key.");
      const { kind, id, key } = item;
      const ref = { kind, id };
      const path = filePath(ref);
      if (kind === "dashboard" && key !== id)
        throw new Error("Dashboard path and document key do not match.");
      const identity = kind + ":" + key;
      if (this.files.has(path) || identities.has(identity))
        throw new Error("Ambiguous Home Assistant file list.");
      identities.add(identity);
      this.files.set(path, { ref, key });
      this.directories.get(`/${kind}s`)!.push(documentFilename(ref));
    }
    for (const folder of folders) this.directories.get("/" + folder)!.sort();
  }

  changesSince(previous: WorkspaceIndex) {
    const created = [...this.files.keys()].filter(
      (path) => !previous.files.has(path),
    );
    const deleted = [...previous.files.keys()].filter(
      (path) => !this.files.has(path),
    );
    return { created, deleted };
  }

  list(path: string) {
    return this.directories.get(path)?.slice();
  }

  file(path: string) {
    const item = this.files.get(path);
    if (item) return { ref: { ...item.ref }, key: item.key };
    return;
  }
}
