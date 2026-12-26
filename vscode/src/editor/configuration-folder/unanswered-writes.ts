import { window } from "vscode";

import { t, withoutLinks } from "../../i18n.ts";
import type { FolderConnection } from "./folder-connection.ts";
import type { FolderPaths } from "./folder-paths.ts";
import { isBelow, nameOf } from "./listings.ts";
import {
  digest,
  type ExpectedFile,
  thereAt,
  type WriteResult,
} from "./protocol.ts";

// What an editor or an upload starts from.
type Origin = {
  // A save of an editor, and not an upload.
  saved: boolean;
  // The version the text of that editor started from.
  base?: string;
};

type UnansweredWrite = Origin & {
  hash: string;
  // The editor that sent it closed, so no typing goes on from it.
  closed: boolean;
  // The home stayed away for too long to say what became of it.
  late: boolean;
};

// Saves and uploads whose answer got lost. The next one to the same file looks
// first.
export class UnansweredWrites {
  private readonly connection: FolderConnection;
  private readonly paths: FolderPaths;
  private readonly isSaving: (path: string) => boolean;
  private readonly sent: Map<string, UnansweredWrite>;

  constructor(
    connection: FolderConnection,
    paths: FolderPaths,
    isSaving: (path: string) => boolean,
  ) {
    this.connection = connection;
    this.paths = paths;
    this.isSaving = isSaving;
    this.sent = new Map();
  }

  // What the home has when the write before this one arrived after all. This
  // one then starts from what it sent itself.
  async arrivedBefore(
    path: string,
    { saved, base }: Origin,
  ): Promise<ExpectedFile | undefined> {
    const sent = this.sent.get(path);
    if (!sent) return;
    // An editor did not see what something else sent to its file. The same goes
    // for a new editor, and for one that starts from another version by now.
    if (sent.saved !== saved || sent.closed || sent.base !== base) {
      this.sent.delete(path);
      return;
    }

    const now = await this.connection.ask((remote) =>
      thereAt(remote, path, true),
    );
    this.sent.delete(path);
    return now?.hash === sent.hash ? { hash: sent.hash } : undefined;
  }

  // The answer to this write got lost. Finds out whether it arrived.
  async recover(
    path: string,
    bytes: Uint8Array,
    error: unknown,
    { saved, base }: Origin,
  ): Promise<WriteResult> {
    const hash = await digest(bytes);
    const sent: UnansweredWrite = {
      hash,
      base,
      saved,
      closed: saved && !this.paths.openDocument(path),
      late: false,
    };
    this.sent.set(path, sent);

    let looked = false;
    try {
      const { marker, changed, size } = await this.connection.afterLost(
        error,
        async (remote) => {
          const found = await thereAt(remote, path, true);
          looked = true;
          return found?.hash === hash && found;
        },
      );
      this.sent.delete(path);
      return { marker: marker ?? "", changed, size, hash };
    } catch (unknown) {
      sent.late = !looked;
      throw unknown;
    }
  }

  // The home is back after Spook had to say that it did not know whether a save
  // arrived. Look once, and never send it again.
  async lookForLate() {
    for (const [path, sent] of [...this.sent]) {
      if (!sent.saved || !sent.late) continue;
      const now = await this.connection.ask((remote) =>
        thereAt(remote, path, true),
      );
      // The person saved again already, and that one says how it went.
      if (this.sent.get(path) !== sent || this.isSaving(path)) continue;
      sent.late = false;

      if (now?.hash === sent.hash)
        void window.showInformationMessage(
          t("Saved {0} to {1}.", nameOf(path), this.connection.name) +
            " " +
            t("Spook checked it after the connection came back."),
        );
      // What another person put there says nothing about this save.
      else if (sent.base ? now?.hash === sent.base : !now)
        void window.showWarningMessage(
          withoutLinks(nameOf(path)) +
            " · " +
            this.connection.dropped().message,
        );
    }
  }

  editorClosed(path: string) {
    const sent = this.sent.get(path);
    if (sent) sent.closed = true;
  }

  forget(path: string) {
    this.sent.delete(path);
  }

  forgetBelow(folder: string) {
    for (const path of this.sent.keys())
      if (path === folder || isBelow(path, folder)) this.sent.delete(path);
  }

  clear() {
    this.sent.clear();
  }
}
