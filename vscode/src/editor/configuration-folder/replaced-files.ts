import { window } from "vscode";

import { t } from "../../i18n.ts";
import { join } from "../configuration/paths.ts";
import type { FolderConnection } from "./folder-connection.ts";
import type { FolderEntries } from "./folder-entries.ts";
import { parentOf } from "./listings.ts";
import { restoreDeleted, thereAt } from "./protocol.ts";

// The home keeps a deleted file a little longer than this.
const keptFor = 110_000;

// A file VS Code deleted, with the name the home keeps it under. There is no
// name when the answer of the home got lost.
export type Deletion = { aside?: string };

// VS Code replaces a file by deleting the old one before it sends the new one.
// When that one does not get there, the person would have neither. The home puts
// the old one back when it says no itself, and for a new one it never got to
// hear about this asks for that. Each time it looks how it ended, and tells the
// person when the old one is not back in its place.
//
// However long the new one takes, it only goes to an empty place. That ends when
// something arrived there, when it failed and the person knows, or when an editor
// saves a file that came there since.
export class ReplacedFiles {
  private readonly connection: FolderConnection;
  private readonly entries: FolderEntries;
  private readonly isSaving: (path: string) => boolean;
  // The last thing VS Code deleted in each place.
  private readonly deletions: Map<string, Deletion>;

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

  deleted(path: string, aside?: string) {
    this.deletions.set(path, { aside });
  }

  // The work puts a file there, and hears which one VS Code deleted for it. When
  // it fails, that one comes back.
  async by<T>(path: string, work: (deletion?: Deletion) => Promise<T>) {
    const deletion = this.deletions.get(path);
    try {
      const result = await work(deletion);
      this.forget(path, deletion);
      return result;
    } catch (error) {
      // Unless an editor said that it is about another file.
      if (deletion && this.deletions.has(path))
        void this.putBack(path, deletion);
      throw error;
    }
  }

  // VS Code can have deleted the next file in that place already. That one stays.
  forget(path: string, deletion: Deletion | undefined) {
    if (this.deletions.get(path) === deletion) this.deletions.delete(path);
  }

  clear() {
    this.deletions.clear();
  }

  private async putBack(path: string, deletion: Deletion) {
    const { aside } = deletion;
    let there: boolean | undefined;
    let keptAs: string | undefined;
    try {
      const remote = await this.connection.back(keptFor);
      // The person tried again already. That one takes care of it now.
      if (this.isSaving(path) && this.deletions.get(path) === deletion) return;
      if (remote) {
        if (aside) {
          // Also when a file is there. That can be one of another person.
          await restoreDeleted(remote, aside);
          if (await thereAt(remote, join(parentOf(path), aside)))
            keptAs = aside;
        }
        there = !!(await thereAt(remote, path));
      }
    } catch {
      // Then it is not known, and the message says so.
    }
    this.forget(path, deletion);
    this.entries.lookAfterChange();

    const { name } = this.connection;
    if (keptAs) {
      void window.showWarningMessage(
        t(
          "The new {0} did not arrive on {1}. The old one is still there, as {2}.",
          path,
          name,
          keptAs,
        ),
      );
      return;
    }
    if (there) return;

    if (there === false) {
      void window.showWarningMessage(
        // Without its name, the home did not hear that the old one can go.
        !aside
          ? t(
              "The new {0} did not arrive on {1}. The old one can come back by itself within two minutes.",
              path,
              name,
            )
          : t(
              "{0} is gone from {1}. VS Code deleted the old file first, and the new one did not arrive. Upload it again.",
              path,
              name,
            ),
      );
      return;
    }

    void window.showWarningMessage(
      [
        t(
          "VS Code deleted {0} to replace it, and Spook could not check whether the new file arrived on {1}. Look there before you try again.",
          path,
          name,
        ),
        aside && t("The old one can still be there, as {0}.", aside),
      ]
        .filter(Boolean)
        .join(" "),
    );
  }
}
