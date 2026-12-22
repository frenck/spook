import { t } from "../../i18n.ts";
import type { DocumentRef } from "../drafts/draft.ts";
import { documentFilename } from "./explorer-model.ts";

const baseFolders = ["automations", "scripts", "dashboards"];
const sceneFolders = [...baseFolders, "scenes"];
export function workspaceFolders(includeScenes: boolean) {
  return includeScenes ? sceneFolders : baseFolders;
}
type WorkspaceFile = { ref: DocumentRef; key: string };

function validReference({ kind, id }: DocumentRef) {
  if (typeof id !== "string") return false;
  switch (kind) {
    case "automation":
      return /^automation\.[a-z0-9_]+$/.test(id);
    case "scene":
      return /^scene\.[a-z0-9_]+$/.test(id);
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
    throw new Error(t("Invalid Home Assistant document reference."));
  return `/${ref.kind}s/${documentFilename(ref)}`;
}

export class WorkspaceIndex {
  private readonly files = new Map<string, WorkspaceFile>();
  private readonly directories = new Map<string, string[]>();
  // Home Assistant could not read these. That says nothing about what is there.
  private readonly unreadable = new Map<string, string>();

  constructor(raw: unknown, includeScenes?: boolean) {
    if (!Array.isArray(raw))
      throw new Error(t("Home Assistant did not return a file list."));
    const folders = workspaceFolders(
      includeScenes ?? raw.some((row) => row?.kind === "scene"),
    );
    this.directories.set("/", folders);
    for (const folder of folders) this.directories.set("/" + folder, []);

    // A storage key is opaque. It identifies a draft, never a path segment.
    const identities = new Set<string>();
    for (const item of raw) {
      const folder = `/${item?.kind}s`;
      if (
        typeof item?.unreadable === "string" &&
        this.directories.has(folder)
      ) {
        this.unreadable.set(folder, item.unreadable);
        continue;
      }
      if (typeof item?.key !== "string" || !item.key.trim())
        throw new Error(t("Missing Home Assistant document key."));
      const { kind, id, key } = item;
      const ref = { kind, id };
      const path = filePath(ref);
      if (kind === "scene" && includeScenes === false)
        throw new Error(t("Unexpected scene in the Home Assistant file list."));
      if (kind === "dashboard" && key !== id)
        throw new Error(t("Dashboard path and document key do not match."));
      const identity = kind + ":" + key;
      if (this.files.has(path) || identities.has(identity))
        throw new Error(t("Ambiguous Home Assistant file list."));
      identities.add(identity);
      this.files.set(path, { ref, key });
      this.directories.get(`/${kind}s`)!.push(documentFilename(ref));
    }
    for (const folder of folders) this.directories.get("/" + folder)!.sort();
  }

  // Keep what was listed before, so no open document looks deleted.
  keepUnreadable(previous: WorkspaceIndex) {
    for (const folder of this.unreadable.keys()) {
      const names = previous.directories.get(folder);
      if (!names?.length) continue;
      this.directories.set(folder, names.slice());
      for (const name of names) {
        const path = folder + "/" + name;
        this.files.set(path, previous.files.get(path)!);
      }
    }
  }

  // Why a folder is empty, when its documents could not be read.
  problem(folder: string) {
    return this.directories.get(folder)?.length
      ? undefined
      : this.unreadable.get(folder);
  }

  changesSince(previous: WorkspaceIndex) {
    const created = [...this.files.keys()].filter(
      (path) => previous.files.get(path)?.key !== this.files.get(path)?.key,
    );
    const deleted = [...previous.files.keys()].filter(
      (path) => this.files.get(path)?.key !== previous.files.get(path)?.key,
    );
    return { created, deleted };
  }

  list(path: string) {
    return this.directories.get(path)?.slice();
  }

  byKey(kind: DocumentRef["kind"], key: string) {
    for (const file of this.files.values())
      if (file.ref.kind === kind && file.key === key)
        return { ref: { ...file.ref }, key };
  }

  file(path: string) {
    const item = this.files.get(path);
    if (item) return { ref: { ...item.ref }, key: item.key };
    return;
  }
}
