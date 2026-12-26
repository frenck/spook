import {
  type EventEmitter,
  type FileChangeEvent,
  FileChangeType,
  FileSystemError,
  type Uri,
  workspace,
} from "vscode";

import { join } from "../configuration/paths.ts";
import type { FolderConnection } from "./folder-connection.ts";
import type { FolderPaths } from "./folder-paths.ts";
import {
  type Difference,
  folderListings,
  isSystemFile,
  type KnownFolder,
  nameOf,
  parentOf,
} from "./listings.ts";
import {
  type Entry,
  type FolderListing,
  invalidAnswer,
  listed as mostListed,
  listFolders,
  longestPath,
  thereAt,
} from "./protocol.ts";
import { closedReason } from "./reasons.ts";

// VS Code asks about a file and then about the same file again. An answer of a
// moment ago is good enough for that. A write never leans on it: the home
// compares what is there itself.
const fresh = 2_000;
// VS Code looks for many files that nobody has. The oldest make room.
const mostEmpty = 1_000;

const changeTypes = {
  created: FileChangeType.Created,
  changed: FileChangeType.Changed,
  deleted: FileChangeType.Deleted,
};

type EntriesHost = {
  events: EventEmitter<FileChangeEvent[]>;
  // Something is closed, or no longer. Its decoration follows.
  decorate(uris: Uri[]): void;
  hidesSystemFiles(): boolean;
};

// What is in the folder, as far as VS Code asked, and what changes in it.
export class FolderEntries {
  private readonly connection: FolderConnection;
  private readonly paths: FolderPaths;
  private readonly host: EntriesHost;
  private readonly listings: ReturnType<typeof folderListings>;
  // One list for everything that asks at the same moment.
  private readonly requests: Map<string, Promise<KnownFolder>>;
  // Goes up when something changed from here. An answer that was on its way by
  // then can be from before.
  private revision: number;
  // The Explorer got to see nothing before. Tell it what is there.
  private blank: boolean;
  // Where nothing was, the last time VS Code looked. It reads a new file after
  // that, and signing out in between changes nothing about what the person saw.
  private readonly empty: Set<string>;

  constructor(
    connection: FolderConnection,
    paths: FolderPaths,
    host: EntriesHost,
  ) {
    this.connection = connection;
    this.paths = paths;
    this.host = host;
    this.listings = folderListings();
    this.requests = new Map();
    this.revision = 0;
    this.blank = false;
    this.empty = new Set();
  }

  get hasRoot() {
    return this.listings.hasRoot();
  }

  // What the home said about it already.
  known(path: string) {
    return this.listings.get(parentOf(path))?.entries.get(nameOf(path));
  }

  // Whether this is what the person saw there.
  saw(path: string, entry: Entry) {
    return this.listings.saw(path, entry);
  }

  // The home told the person that this changed.
  told(path: string, entry: Entry) {
    this.listings.told(path, entry);
  }

  // How many of the things in this folder there are, when that is not all.
  cutAt(path: string) {
    const listing = this.listings.get(path);
    return listing?.cut ? this.visible(path, listing).length : undefined;
  }

  async in(path: string) {
    this.connection.refuseUntrusted();
    const known = this.listings.get(path);
    // While a home is away, what it showed before stays.
    if (known && (this.connection.away || Date.now() - known.at < fresh))
      return known;
    return this.list(path);
  }

  // What the home said last, however long ago. When something changed since
  // then, that comes as an event.
  async heard(path: string) {
    return this.listings.get(path) ?? this.list(path);
  }

  async at(path: string): Promise<Entry | undefined> {
    const folder = await this.in(parentOf(path));
    const entry = folder.entries.get(nameOf(path));
    if (entry || !folder.cut) return entry;

    // More than the home lists. Ask for this one by itself.
    return this.connection.ask((remote) => thereAt(remote, path));
  }

  // What VS Code knows about this place by now.
  looked(path: string, there: boolean) {
    this.empty.delete(path);
    if (!there) this.empty.add(path);
    const [oldest] = this.empty;
    if (this.empty.size > mostEmpty) this.empty.delete(oldest);
  }

  // Whether VS Code writes there because nothing was. Only says so once: the
  // person knows after that.
  cameSince(path: string) {
    return this.empty.delete(path);
  }

  // Fails when it is not there, or closed.
  async existing(uri: Uri, path: string) {
    const entry = await this.at(path);
    if (!entry) throw FileSystemError.FileNotFound(uri);
    if (entry.closed)
      throw FileSystemError.NoPermissions(closedReason(entry.closed));
    return entry;
  }

  // What the Explorer gets to see in a folder.
  async show(path: string) {
    const folder = await (path ? this.in(path) : this.top());
    const visible = this.visible(path, folder);
    this.listings.show(path, visible);
    return visible;
  }

  put(path: string, entry: Entry | undefined) {
    this.revision++;
    this.looked(path, !!entry);
    this.listings.put(path, entry);
  }

  tell(changes: Difference[]) {
    if (!changes.length) return;
    const found = changes.map(({ path, type }) => ({
      uri: this.paths.uriOf(path),
      type: changeTypes[type],
    }));
    this.host.decorate(found.map(({ uri }) => uri));
    this.host.events.fire(found);
  }

  // One question about every folder VS Code looked in, not about their files.
  async lookAgain(folders = this.listings.all(), signal?: AbortSignal) {
    if (!this.connection.live) return;
    if (!this.hasRoot) folders.unshift({ path: "", marker: "" });
    const started = this.revision;

    let asked = folders.slice(0, mostListed);
    while (asked.length) {
      signal?.throwIfAborted();
      const answers = await this.connection.ask((remote) =>
        listFolders(remote, asked),
      );
      if (started !== this.revision) return;

      const changes: Difference[] = [];
      const later = new Set<string>();
      for (const answer of answers) {
        if (!("refused" in answer)) changes.push(...this.take(answer));
        else if (answer.refused.reason === "busy") later.add(answer.path);
        else if (
          ["missing", "closed", "not_a_folder"].includes(answer.refused.reason)
        )
          this.listings.forget(answer.path);
      }
      this.tell(changes);

      // One answer holds as much as one large folder. The rest comes next.
      if (later.size === asked.length) return;
      asked = asked.filter(({ path }) => later.has(path));
    }
  }

  // The folders these files are in, for who comes along them next. Never more
  // than there is room for, and the first ones come last: those stay longest.
  async lookAhead(files: string[], signal: AbortSignal) {
    const folders = new Set<string>();
    for (const file of files)
      for (let end = 0; (end = file.indexOf("/", end + 1)) > 0;) {
        const path = file.slice(0, end);
        const parent = this.listings.get(parentOf(path));
        // Not there, so nothing below it is either.
        if (parent && !parent.entries.has(nameOf(path))) break;
        folders.add(path);
      }
    const unknown = [...folders]
      .slice(0, mostListed - 1)
      .reverse()
      .filter((path) => path.length <= longestPath && !this.listings.get(path))
      .map((path) => ({ path, marker: "" }));
    if (unknown.length) await this.lookAgain(unknown, signal);
  }

  // For when nothing waits for it. The next look finds what this one missed.
  lookAgainSoon() {
    void this.lookAgain().catch(() => undefined);
  }

  // Something is not the way it was here, so whatever is on its way is old.
  lookAfterChange() {
    this.revision++;
    this.lookAgainSoon();
  }

  // The person changed whether the Explorer shows them.
  systemFilesChanged() {
    const type = this.host.hidesSystemFiles() ? "deleted" : "created";
    const changes: Difference[] = [];
    for (const { path: folder } of this.listings.all())
      for (const entry of this.listings.get(folder)?.entries.values() ?? []) {
        const path = join(folder, entry.name);
        if (isSystemFile(path, entry)) changes.push({ path, type });
      }
    this.tell(changes);
  }

  // Forgets all of it, and says which names go from the top of the folder.
  clear(): Difference[] {
    const gone = [...(this.listings.get("")?.entries.keys() ?? [])];
    this.listings.clear();
    this.blank = true;
    return gone.map((path) => ({ path, type: "deleted" }));
  }

  private list(path: string) {
    const previous = this.requests.get(path);
    if (previous) return previous;
    const request = this.fetch(path).finally(() => {
      if (this.requests.get(path) === request) this.requests.delete(path);
    });
    this.requests.set(path, request);
    return request;
  }

  private async fetch(path: string) {
    while (true) {
      const started = this.revision;
      const marker = this.listings.get(path)?.marker;
      const [answer] = await this.connection.ask((remote) =>
        listFolders(remote, [{ path, marker }]),
      );
      // Something changed from here in the meantime. This can be from before.
      if (started !== this.revision) continue;
      if ("refused" in answer) {
        this.listings.forget(path);
        throw answer.refused;
      }

      this.tell(this.take(answer));
      const folder = this.listings.get(path);
      // It says that nothing changed, about a folder that is new here.
      if (!folder) throw invalidAnswer();
      return folder;
    }
  }

  private take(listing: FolderListing) {
    const changes = this.listings.take(listing);
    if (this.blank && !listing.path && listing.entries) {
      this.blank = false;
      for (const { name } of listing.entries)
        changes.push({ path: name, type: "created" });
    }
    return changes;
  }

  // VS Code never forgets that the folder of a window could not be opened: the
  // error stays next to it until the window starts over. So nothing is in it
  // yet, a notice in the Explorer says why, and the files come once they can.
  private async top(): Promise<Pick<KnownFolder, "entries">> {
    try {
      return await this.in("");
    } catch (error) {
      const waits = !this.hasRoot && !!this.connection.waitsFor();
      if (workspace.isTrusted && !waits && !this.connection.lost(error))
        throw error;
      const known = workspace.isTrusted ? this.listings.get("") : undefined;
      this.blank = !known;
      return known ?? { entries: new Map() };
    }
  }

  private visible(path: string, { entries }: Pick<KnownFolder, "entries">) {
    const all = [...entries.values()];
    return this.host.hidesSystemFiles()
      ? all.filter((entry) => !isSystemFile(join(path, entry.name), entry))
      : all;
  }
}
