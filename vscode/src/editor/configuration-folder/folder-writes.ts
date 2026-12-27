import {
  env,
  FileSystemError,
  type TextDocument,
  UIKind,
  type Uri,
} from "vscode";

import { t } from "../../i18n.ts";
import type { editorBases } from "./bases.ts";
import { type editorSaves, shows } from "./editor-saves.ts";
import type { FolderConnection, HeldConnection } from "./folder-connection.ts";
import type { FolderEntries } from "./folder-entries.ts";
import type { FolderPaths } from "./folder-paths.ts";
import { nameOf } from "./listings.ts";
import {
  digest,
  type ExpectedFile,
  readWhole,
  Refused,
  type WriteResult,
} from "./protocol.ts";
import { changedMeanwhile, closedReason, unsavedText } from "./reasons.ts";
import type { Deletion } from "./replaced-files.ts";
import { transfers } from "./transfers.ts";
import { UnansweredWrites } from "./unanswered-writes.ts";

type WriteOptions = {
  create: boolean;
  overwrite: boolean;
  // VS Code deleted the file that was here, to make room for this one.
  deletion?: Deletion;
};

type WritesHost = {
  connection: FolderConnection;
  paths: FolderPaths;
  entries: FolderEntries;
  bases: ReturnType<typeof editorBases>;
  saves: ReturnType<typeof editorSaves>;
  // The person saved over a version of the home that they did not see.
  compare(uri: Uri): void;
  // An editor saves another file than the one VS Code deleted here.
  savesAnother(path: string, deletion: Deletion): void;
};

// The saves of editors and the uploads to one configuration folder. Makes sure
// that none of them writes over something the person did not see.
export class FolderWrites {
  readonly unanswered: UnansweredWrites;
  private readonly host: WritesHost;
  private readonly uploads: ReturnType<typeof transfers>;
  private readonly saving: Set<string>;
  // Files with an offer to compare on the screen.
  private readonly conflicts: Set<string>;

  constructor(host: WritesHost) {
    const { connection, paths } = host;
    this.host = host;
    this.uploads = transfers(() => connection.name);
    this.saving = new Set();
    this.conflicts = new Set();
    this.unanswered = new UnansweredWrites(connection, paths, (path) =>
      this.isSaving(path),
    );
  }

  isSaving(path: string) {
    return this.saving.has(path);
  }

  editorClosed(path: string) {
    this.conflicts.delete(path);
    this.unanswered.editorClosed(path);
  }

  async write(uri: Uri, bytes: Uint8Array, options: WriteOptions) {
    const { connection, paths } = this.host;
    const path = paths.relative(uri);
    if (!path) throw FileSystemError.FileIsADirectory(uri);
    if (connection.away)
      throw FileSystemError.Unavailable(
        t(
          "{0} is not connected, so this file is not saved. Your changes stay in the editor. Save again when it is back.",
          connection.name,
        ),
      );
    if (this.isSaving(path))
      throw FileSystemError.Unavailable(
        t("This file is still being saved. Try again in a moment."),
      );

    this.saving.add(path);
    try {
      await this.prepareAndSend(uri, path, bytes, options);
    } finally {
      this.saving.delete(path);
    }
  }

  private async prepareAndSend(
    uri: Uri,
    path: string,
    bytes: Uint8Array,
    options: WriteOptions,
  ) {
    const { connection, paths, entries, bases, saves } = this.host;
    const held = await connection.session();
    const doc = paths.openDocument(path);
    const save = doc && (await saves.wrote(path, doc, bytes));
    // The editor that saves. Without one, this is an upload.
    const editor = save ? doc : undefined;
    if (!editor) this.refuseUnsaved(path);

    const entry = await this.entryToReplace(uri, path, options);
    let { deletion } = options;
    // Another person made this one since, and nobody was asked about it.
    if (entry && !editor && (entries.cameSince(path) || deletion))
      throw new Refused("exists");
    if (entry && deletion) {
      // An editor says itself which version it changes.
      this.host.savesAnother(path, deletion);
      deletion = undefined;
    }

    let expected: ExpectedFile;
    if (deletion?.aside) expected = { aside: deletion.aside };
    else if (!entry) expected = { nothing: true };
    else if (editor)
      expected = await this.versionSeen(path, editor, !!save?.automatic);
    else expected = { marker: entry.marker };

    const base = editor && (await bases.get(path));
    const origin = { saved: !!editor, base };
    const chosen = !!editor && "hash" in expected && expected.hash !== base;
    if (!chosen && !deletion)
      expected =
        (await this.unanswered.arrivedBefore(path, origin)) ?? expected;

    const existed = "hash" in expected || "marker" in expected;
    if (
      existed &&
      !editor &&
      env.uiKind === UIKind.Web &&
      !(await this.uploads.mayReplace(path))
    )
      throw FileSystemError.FileExists(t("{0} stays as it was.", nameOf(path)));

    let result: WriteResult;
    try {
      result = await this.send(held, path, bytes, expected, !!editor);
    } catch (error) {
      if (!connection.lost(error))
        throw editor ? this.refusedSave(error, path) : this.refused(error);
      result = await this.unanswered.recover(path, bytes, error, origin);
    }
    await this.arrived(path, bytes, result, { existed, saved: !!editor });
  }

  private send(
    held: HeldConnection,
    path: string,
    bytes: Uint8Array,
    expected: ExpectedFile,
    saved: boolean,
  ) {
    const { connection } = this.host;
    connection.check(held);
    if (saved) return this.uploads.save(held.remote, path, bytes, expected);
    return this.uploads.upload(held.remote, path, bytes, expected, () => {
      connection.check(held);
      this.refuseUnsaved(path);
    });
  }

  // What is there now, when these options allow another file in its place.
  private async entryToReplace(
    uri: Uri,
    path: string,
    { create, overwrite }: WriteOptions,
  ) {
    const entry = await this.host.entries.at(path);
    if (!entry) {
      if (create) return;
      throw FileSystemError.FileNotFound(uri);
    }
    if (entry.closed)
      throw FileSystemError.NoPermissions(closedReason(entry.closed));
    if (entry.folder) throw FileSystemError.FileIsADirectory(uri);
    if (create && !overwrite) throw FileSystemError.FileExists(uri);
    return entry;
  }

  // The version the person meant to change with this save.
  private async versionSeen(
    path: string,
    editor: TextDocument,
    automatic: boolean,
  ): Promise<ExpectedFile> {
    const { bases } = this.host;
    await bases.shown(path, editor);
    // With Auto Save, the person did not choose between the two versions.
    const chosen = automatic ? undefined : await this.comparedNow(path, editor);
    const base = chosen ?? (await bases.get(path));
    // It is not known where the text of this editor came from.
    if (!base) throw this.conflict(path);
    return { hash: base };
  }

  // The version the person has in front of them, when that is the one the home
  // has now. Anything can read a newer one in the background. Only what is on
  // the screen says what the person saw.
  private async comparedNow(path: string, editor: TextDocument) {
    const { connection, paths } = this.host;
    if (!editor.isDirty || !paths.comparedWith(path).length) return;
    let bytes: Uint8Array;
    try {
      bytes = await connection.ask((remote) => readWhole(remote, path));
    } catch (error) {
      // The home says the same to the save itself, and better.
      if (error instanceof Refused) return;
      throw error;
    }
    for (const shown of paths.comparedWith(path))
      if (await shows(shown, bytes, editor.encoding)) return digest(bytes);
    return;
  }

  // The person would have to give up one of the two, and did not choose.
  private refuseUnsaved(path: string) {
    if (this.host.paths.openDocument(path)?.isDirty) throw unsavedText(path);
  }

  private refused(error: unknown) {
    // The next save has to know how the file is now, so VS Code can compare.
    if (error instanceof Refused) this.host.entries.lookAfterChange();
    return error;
  }

  private refusedSave(error: unknown, path: string) {
    this.refused(error);
    if (!(error instanceof Refused)) return error;
    if (error.reason === "changed") return this.conflict(path);
    if (error.reason === "gone")
      return FileSystemError.NoPermissions(
        t(
          "This file is gone from {0}, so nothing was written. Save again to put it back.",
          this.host.connection.name,
        ),
      );
    return error;
  }

  private conflict(path: string) {
    // Auto Save tries again and again. One offer is enough.
    if (!this.conflicts.has(path)) {
      this.conflicts.add(path);
      this.host.compare(this.host.paths.uriOf(path));
    }
    return changedMeanwhile(this.host.connection.name);
  }

  private async arrived(
    path: string,
    bytes: Uint8Array,
    { marker, changed, size, hash }: WriteResult,
    { existed, saved }: { existed: boolean; saved: boolean },
  ) {
    const { bases, entries } = this.host;
    this.unanswered.forget(path);
    this.conflicts.delete(path);
    await (saved ? bases.wrote : bases.read)(path, hash, bytes);
    const link = entries.known(path)?.link;
    entries.put(path, {
      name: nameOf(path),
      folder: false,
      size,
      changed,
      marker,
      ...(link && { link }),
    });
    entries.tell([{ path, type: existed ? "changed" : "created" }]);
  }
}
