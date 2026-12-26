import {
  type EventEmitter,
  type ExtensionContext,
  type FileChangeEvent,
  FilePermission,
  type FileStat,
  FileSystemError,
  FileType,
  type TextDocument,
  type Uri,
} from "vscode";

import type { Away } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";
import { join } from "../configuration/paths.ts";
import type { HomeWorkspace } from "../workspace/home-workspace.ts";
import { editorBases } from "./bases.ts";
import { droppedText } from "./dropped-text.ts";
import { editorSaves } from "./editor-saves.ts";
import {
  type ConnectionHost,
  FolderConnection,
  type HeldConnection,
} from "./folder-connection.ts";
import { FolderEntries } from "./folder-entries.ts";
import { FolderPaths } from "./folder-paths.ts";
import { FolderPolling } from "./folder-polling.ts";
import { FolderWrites } from "./folder-writes.ts";
import { nameOf } from "./listings.ts";
import {
  type Change,
  type Changed,
  changePath,
  digest,
  type Entry,
  longestPath,
  lookAt,
  readWhole,
  receivedDeleted,
  Refused,
  thereAt,
} from "./protocol.ts";
import { readTogether } from "./read-together.ts";
import {
  changedMeanwhile,
  fileError,
  notSeen,
  unsavedText,
} from "./reasons.ts";
import { type Deletion, ReplacedFiles } from "./replaced-files.ts";

const mostRereads = 3;

type FolderHost = ConnectionHost & {
  events: EventEmitter<FileChangeEvent[]>;
  // Something is closed, or no longer. Its decoration follows.
  decorate(uris: Uri[]): void;
  hidesSystemFiles(): boolean;
  // The person saved over a version of the home that they did not see.
  compare(folder: ConfigurationFolder, uri: Uri): void;
};

// The configuration folder of one home, as the files of VS Code. The home
// decides about every path, each time again. Here is only what makes it quick,
// and what makes sure that nothing goes over a file the person did not see.
export class ConfigurationFolder {
  readonly home: string;
  private readonly connection: FolderConnection;
  private readonly paths: FolderPaths;
  private readonly entries: FolderEntries;
  private readonly polling: FolderPolling;
  private readonly writes: FolderWrites;
  private readonly replaced: ReplacedFiles;
  private readonly bases: ReturnType<typeof editorBases>;
  private readonly saves: ReturnType<typeof editorSaves>;
  private readonly droppedTexts: ReturnType<typeof droppedText>;

  constructor(
    context: ExtensionContext,
    { home, root }: HomeWorkspace,
    host: FolderHost,
  ) {
    this.home = home;
    this.connection = new FolderConnection(home, host);
    this.paths = new FolderPaths(root);
    this.entries = new FolderEntries(this.connection, this.paths, host);
    this.polling = new FolderPolling(this.connection, this.entries);
    this.bases = editorBases(
      context.workspaceState,
      "spook.folderBase." + root.toString() + "/",
      (path) => this.paths.openDocument(path),
    );
    this.saves = editorSaves();
    this.droppedTexts = droppedText();
    this.writes = new FolderWrites({
      connection: this.connection,
      paths: this.paths,
      entries: this.entries,
      bases: this.bases,
      saves: this.saves,
      compare: (uri) => host.compare(this, uri),
      savesAnother: (path, deletion) => this.replaced.forget(path, deletion),
    });
    this.replaced = new ReplacedFiles(this.connection, this.entries, (path) =>
      this.writes.isSaving(path),
    );
  }

  update(remote: Remote | undefined, away: Away | undefined) {
    const now = this.connection.update(remote, away);
    if (now === "away") this.polling.stop();
    else if (now === "gone") this.goodbye();
    else if (now === "back") {
      for (const doc of this.paths.documents())
        void this.bases.shown(this.paths.relative(doc.uri), doc);
      // Files can have changed while the home was away.
      this.entries.lookAgainSoon();
      // What this one misses, it looks for the next time the home is back.
      void this.writes.unanswered.lookForLate().catch(() => undefined);
      this.polling.schedule();
    }
  }

  // What keeps the files off the screen.
  waitsFor() {
    return this.entries.hasRoot ? undefined : this.connection.waitsFor();
  }

  watch() {
    return this.polling.watch();
  }

  // What the home said about it already.
  known(uri: Uri) {
    return this.entries.known(this.paths.relative(uri));
  }

  // How many of the things in this folder there are, when that is not all.
  cutAt(uri: Uri) {
    return this.entries.cutAt(this.paths.relative(uri));
  }

  // The home that gets a save of this file.
  destination(uri: Uri) {
    return this.paths.owns(uri) ? this.connection.live : undefined;
  }

  unsaved() {
    return this.paths.documents().some((doc) => doc.isDirty);
  }

  systemFilesChanged() {
    this.entries.systemFilesChanged();
  }

  windowFocused(focused: boolean) {
    this.polling.windowFocused(focused);
  }

  dispose() {
    this.polling.dispose();
  }

  stat(uri: Uri) {
    return this.readable(uri, this.statOf(uri));
  }

  readDirectory(uri: Uri) {
    return this.readable(uri, this.namesIn(uri));
  }

  readFile(uri: Uri) {
    return this.readable(uri, this.read(uri));
  }

  async list(uri: Uri) {
    const path = this.paths.relative(uri);
    const { entries, cut } = await this.entries.heard(path);
    // The home refuses a question about a path that is longer.
    const listed = [...entries.values()]
      .filter(({ name }) => join(path, name).length <= longestPath)
      .map((entry): [string, FileType] => [entry.name, typeOf(entry)]);
    return { entries: listed, cut };
  }

  lookAhead(uris: Uri[], signal: AbortSignal) {
    const paths = uris.map((uri) => this.paths.relative(uri));
    return this.entries.lookAhead(paths, signal);
  }

  readTogether(uris: Uri[], limit: number, signal: AbortSignal) {
    const paths = uris.map((uri) => this.paths.relative(uri));
    return readTogether(this.connection, paths, limit, signal);
  }

  writeFile(
    uri: Uri,
    bytes: Uint8Array,
    options: { create: boolean; overwrite: boolean },
  ) {
    const path = this.paths.relative(uri);
    return this.readable(
      uri,
      this.replaced.by(path, (deletion) =>
        this.writes.write(uri, bytes, { ...options, deletion }),
      ),
    );
  }

  createDirectory(uri: Uri) {
    return this.readable(uri, this.makeFolder(uri));
  }

  rename(from: Uri, to: Uri) {
    const target = this.paths.relative(to);
    return this.readable(
      from,
      this.replaced.by(target, (deletion) => this.move(from, target, deletion)),
    );
  }

  copy(from: Uri, to: Uri) {
    const target = this.paths.relative(to);
    return this.readable(
      from,
      this.replaced.by(target, (deletion) =>
        this.copyTo(from, target, deletion),
      ),
    );
  }

  delete(uri: Uri, recursive: boolean) {
    return this.readable(uri, this.remove(uri, recursive));
  }

  documentOpened(doc: TextDocument) {
    if (this.paths.owns(doc.uri))
      void this.bases.shown(this.paths.relative(doc.uri), doc);
  }

  documentChanged(doc: TextDocument) {
    if (!this.paths.owns(doc.uri)) return;
    const path = this.paths.relative(doc.uri);
    this.saves.changed(path, doc);
    void this.bases.shown(path, doc);
  }

  documentSaving(doc: TextDocument, automatic: boolean) {
    if (this.paths.owns(doc.uri))
      this.saves.begins(this.paths.relative(doc.uri), doc, automatic);
  }

  async documentSaved(doc: TextDocument) {
    if (!this.paths.owns(doc.uri)) return;
    const path = this.paths.relative(doc.uri);
    this.saves.over(path);
    this.droppedTexts.saved(path);
    if (await this.bases.savedOtherText(path, doc))
      this.entries.tell([{ path, type: "changed" }]);
  }

  documentClosed(doc: TextDocument) {
    if (!this.paths.owns(doc.uri)) return;
    const path = this.paths.relative(doc.uri);
    if (this.paths.openDocument(path)) return;
    this.saves.over(path);
    void this.bases.closed(path);
    this.writes.editorClosed(path);
  }

  // VS Code deletes these, or puts something else in their place.
  filesGoing(uris: readonly Uri[]) {
    for (const uri of uris) {
      if (!this.paths.owns(uri)) continue;
      const path = this.paths.relative(uri);
      const unsaved = this.paths.unsavedBelow(path);
      this.droppedTexts.announced(
        path,
        new Map(unsaved.map((doc) => [this.paths.relative(doc.uri), doc])),
      );
    }
  }

  // What the home refuses, the way VS Code reads errors.
  private async readable<T>(uri: Uri, work: Promise<T>) {
    try {
      return await work;
    } catch (error) {
      throw error instanceof Refused
        ? fileError(error, this.connection.name, uri)
        : error;
    }
  }

  private async statOf(uri: Uri): Promise<FileStat> {
    const path = this.paths.relative(uri);
    if (!path) return { type: FileType.Directory, ctime: 0, mtime: 0, size: 0 };
    const entry = await this.entries.at(path);
    this.entries.looked(path, !!entry);
    if (!entry) throw FileSystemError.FileNotFound(uri);
    return {
      type: typeOf(entry),
      ctime: 0,
      mtime: entry.changed,
      size: entry.size,
      ...(entry.closed && { permissions: FilePermission.Readonly }),
    };
  }

  private async namesIn(uri: Uri): Promise<[string, FileType][]> {
    const path = this.paths.relative(uri);
    if (path) await this.entries.existing(uri, path);
    const entries = await this.entries.show(path);
    return entries.map((entry) => [entry.name, typeOf(entry)]);
  }

  private async read(uri: Uri) {
    const path = this.paths.relative(uri);
    // Reading does not need the list, so a file that is open already does not
    // wait for one. It does say why something is closed.
    for (let again = 0; ; again++) {
      try {
        const held = await this.connection.session();
        const bytes = await this.connection.ask((remote) =>
          readWhole(remote, path),
        );
        const hash = await digest(bytes);
        this.connection.check(held);
        await this.bases.read(path, hash, bytes);
        this.entries.looked(path, true);
        return bytes;
      } catch (error) {
        // Two halves of two versions are no file. Start over.
        const between = error instanceof Refused && error.reason === "changed";
        if (!between || again >= mostRereads) throw error;
      }
    }
  }

  private async makeFolder(uri: Uri) {
    const path = this.paths.relative(uri);
    const { marker } = await this.change(
      await this.connection.session(),
      path,
      { make: true },
      // Nothing says that what is there now was made from here.
      async (remote) => ((await thereAt(remote, path)) ? undefined : false),
    );
    this.entries.put(path, {
      name: nameOf(path),
      folder: true,
      size: 0,
      changed: Date.now(),
      marker,
    });
    this.entries.tell([{ path, type: "created" }]);
  }

  private async move(from: Uri, target: string, deletion?: Deletion) {
    const path = this.paths.relative(from);
    const held = await this.connection.session();
    const entry = await this.entries.existing(from, path);
    // VS Code takes unsaved text along to the new name, and would read the file
    // there as what that text started from.
    for (const doc of this.paths.unsavedBelow(path))
      await this.sameAsBefore(doc);

    const { marker } = await this.change(
      held,
      path,
      { rename: target, ...deletion },
      async (remote) => {
        const before = await thereAt(remote, path);
        const after = await thereAt(remote, target);
        // Nothing says that what is over there now came from here.
        return before && !after ? false : undefined;
      },
    );
    await this.bases.moved(path, target);
    this.writes.unanswered.forgetBelow(path);
    this.entries.put(path, undefined);
    this.entries.put(target, { ...entry, name: nameOf(target), marker });
    this.entries.tell([
      { path, type: "deleted" },
      { path: target, type: "created" },
    ]);
  }

  private async sameAsBefore(doc: TextDocument) {
    const path = this.paths.relative(doc.uri);
    await this.bases.shown(path, doc);
    const now = await this.connection.ask((remote) =>
      lookAt(remote, path, true),
    );
    if (now.hash !== (await this.bases.get(path)))
      throw changedMeanwhile(this.connection.name);
  }

  private async copyTo(from: Uri, target: string, deletion?: Deletion) {
    const path = this.paths.relative(from);
    const held = await this.connection.session();
    const entry = await this.entries.existing(from, path);
    const { marker } = await this.change(
      held,
      path,
      { copy: target, ...deletion },
      async (remote) => {
        // A copy takes its name once all of it is there.
        const after = await thereAt(remote, target, true);
        if (!after) return false;
        // A folder has no hash, so there is no telling whose this one is.
        const before = await thereAt(remote, path, true);
        return after.hash && after.hash === before?.hash ? after : undefined;
      },
    );
    this.entries.put(target, { ...entry, name: nameOf(target), marker });
    this.entries.tell([{ path: target, type: "created" }]);
  }

  private async remove(uri: Uri, recursive: boolean) {
    const path = this.paths.relative(uri);
    const unsaved = this.droppedTexts.takeBack(path);
    if (unsaved.length) {
      await Promise.all(unsaved.map(({ again }) => again));
      throw unsavedText(unsaved[0].file);
    }

    const held = await this.connection.session();
    const entry = await this.entries.existing(uri, path);
    // Not everything that deletes a file says so first, and the person can have
    // typed since.
    const [typing] = this.paths.unsavedBelow(path);
    if (typing) throw unsavedText(this.paths.relative(typing.uri));

    // VS Code asks before it looks, and that question can be open for long. A
    // yes is about what was on the screen, and not about what is here now.
    const saw = this.entries.saw(path, entry);
    if (saw === "something else") throw new Refused("changed");
    if (saw === "nothing") throw notSeen(path, this.connection.name);

    const { folder, link, marker } = entry;
    const seen = { folder, ...(link && { link }), ...(marker && { marker }) };
    const { aside } = await this.change(
      held,
      path,
      { delete: seen, recursive },
      async (remote) => {
        const now = await thereAt(remote, path);
        if (!now) return {};
        const same = now.folder === folder && now.marker === marker;
        return same ? false : undefined;
      },
    ).catch(async (error: unknown) => {
      if (error instanceof Refused && error.reason === "changed")
        await this.toldAbout(path, entry);
      throw error;
    });
    if (aside) void receivedDeleted(held.remote, aside).catch(() => undefined);
    if (!folder) this.replaced.deleted(path, aside);
    this.entries.put(path, undefined);
    this.entries.tell([{ path, type: "deleted" }]);
  }

  // The person hears that this changed, so the next try is about what is there
  // by now. Not when a file became a folder: that takes one more try.
  private async toldAbout(path: string, { folder, link }: Entry) {
    try {
      const now = await this.connection.ask((remote) => thereAt(remote, path));
      if (now?.folder === folder && now.link === link)
        this.entries.told(path, now);
    } catch {
      // Then the next try is refused too, and tells them.
    }
  }

  // When the answer gets lost, `finished` looks for what it would have said, or
  // says that it was not done.
  private async change(
    held: HeldConnection,
    path: string,
    what: Change,
    finished: (remote: Remote) => Promise<Changed | false | undefined>,
  ): Promise<Changed> {
    try {
      this.connection.check(held);
      return await changePath(held.remote, path, what);
    } catch (error) {
      if (this.connection.lost(error))
        return this.connection.afterLost(error, finished);
      if (error instanceof Refused) this.entries.lookAfterChange();
      throw error;
    }
  }

  // Signed out, or another home. What this one gave goes, apart from text the
  // person typed and did not save.
  private goodbye() {
    this.polling.stop();
    const gone = this.entries.clear();
    this.bases.clear();
    this.replaced.clear();
    this.writes.unanswered.clear();
    this.paths.closeSavedTabs();
    this.entries.tell(gone);
  }
}

// Home Assistant follows links, and the home already judged where this one
// goes. So the checks read what it leads to, like Home Assistant does.
const typeOf = ({ folder }: Entry) =>
  folder ? FileType.Directory : FileType.File;
