import { window } from "vscode";

import { t } from "../../i18n.ts";
import type { FolderConnection } from "./folder-connection.ts";
import type { FolderEntries } from "./folder-entries.ts";
import { restoreDeleted, thereAt } from "./protocol.ts";

// The home keeps a deleted file a little longer than this.
const keptFor = 110_000;

// VS Code replaces a file by deleting the old one before it sends the new one.
// When that one does not get there, the person would have neither. The home puts
// the old one back when it says no itself. This is for when it never got to hear
// about the new one.
export class ReplacedFiles {
  private readonly connection: FolderConnection;
  private readonly entries: FolderEntries;
  private readonly isSaving: (path: string) => boolean;
  // When VS Code deleted which file.
  private readonly deletions: Map<string, number>;

  constructor(
    connection: FolderConnection,
    entries: FolderEntries,
    isSaving: (path: string) => boolean,
  ) {
    this.connection = connection;
    this.entries = entries;
    this.isSaving = isSaving;
    this.deletions = new Map();
  }

  deleted(path: string) {
    const now = Date.now();
    for (const [old, when] of this.deletions)
      if (now - when > keptFor) this.deletions.delete(old);
    this.deletions.set(path, now);
  }

  // The work puts a file there. When it fails, the old one comes back.
  async by<T>(path: string, work: Promise<T>) {
    try {
      const result = await work;
      this.deletions.delete(path);
      return result;
    } catch (error) {
      const deleted = this.deletions.get(path);
      if (deleted) void this.putBack(path, deleted);
      throw error;
    }
  }

  clear() {
    this.deletions.clear();
  }

  private async putBack(path: string, deleted: number) {
    let there: boolean | undefined;
    try {
      const remote = await this.connection.back(
        Math.max(0, deleted + keptFor - Date.now()),
      );
      // The person tried again already. That one takes care of it now.
      if (this.isSaving(path) || this.deletions.get(path) !== deleted) return;
      if (remote) {
        if (!(await thereAt(remote, path))) await restoreDeleted(remote, path);
        there = !!(await thereAt(remote, path));
      }
    } catch {
      // Then it is not known, and the message says so.
    }
    this.deletions.delete(path);
    this.entries.lookAfterChange();
    if (there) return;

    const { name } = this.connection;
    void window.showWarningMessage(
      there === false
        ? t(
            "{0} is gone from {1}. VS Code deleted the old file first, and the new one did not arrive. Upload it again. With a full disk, the old one can be next to it, with .old- in its name.",
            path,
            name,
          )
        : t(
            "VS Code deleted {0} to replace it, and the new file did not arrive. Look whether the old one is still on {1}.",
            path,
            name,
          ),
    );
  }
}
