import {
  Disposable,
  env,
  FileChangeType,
  FilePermission,
  FileSystemError,
  FileType,
  TabInputCustom,
  TabInputText,
  TabInputTextDiff,
  UIKind,
  Uri,
  window,
  workspace,
  type EventEmitter,
  type ExtensionContext,
  type FileChangeEvent,
  type FileStat,
  type TextDocument,
} from "vscode";
import type { Away } from "../../connection/away.ts";
import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import {
  configurationScheme as scheme,
  type HomeWorkspace,
} from "../workspace/home-workspace.ts";
import { editorBases } from "./bases.ts";
import { droppedText } from "./dropped-text.ts";
import { editorSaves, shows } from "./editor-saves.ts";
import {
  folderListings,
  isBelow,
  isSystemFile,
  join,
  nameOf,
  parentOf,
  type Difference,
} from "./listings.ts";
import {
  changePath,
  digest,
  listed as mostListed,
  listFolders,
  lookAt,
  readPart,
  Refused,
  restoreDeleted,
  type Change,
  type Entry,
  type Expected,
  type Written,
} from "./protocol.ts";
import { closedReason, fileError } from "./reasons.ts";
import { transfers } from "./transfers.ts";

// VS Code asks about a file and then about the same file again. An answer of a
// moment ago is good enough for that. A write never leans on it: the home
// compares what is there itself.
const fresh = 2_000;
const pollEvery = 10_000;
// A home that needs long for its folders gets more rest in between.
const rest = 20;
// How long somebody waits for a dropped connection to say what became of a
// change. After that Spook looks when it is back.
const returnsWithin = 20_000;
const mostRereads = 3;
// The home keeps a deleted file a little longer than this.
const keptFor = 110_000;

export interface FolderHost {
  current(): Remote | undefined;
  startup?: () => Promise<unknown>;
  events: EventEmitter<FileChangeEvent[]>;
  // Something is closed, or no longer. Its decoration follows.
  decorate(uris: Uri[]): void;
  hidesSystemFiles(): boolean;
  // Somebody saved over a version of the home that they did not see.
  compare(folder: ConfigurationFolder, uri: Uri): void;
}

// The connection something was prepared on. It is sent over that one or not at
// all: the next one can be of somebody else.
type Held = { remote: Remote; expected: number };

type Unanswered = {
  hash: string;
  // The version the text of an editor started from. Not there for an upload.
  base?: string;
  saved: boolean;
  // The editor that sent it closed, so nobody goes on from it.
  closed?: boolean;
  // The home stayed away for too long to say what became of it.
  late?: boolean;
};

export type ConfigurationFolder = ReturnType<typeof configurationFolder>;

const code = (error: unknown) =>
  error instanceof Error && "code" in error ? error.code : undefined;

// The configuration folder of one home, as the files of VS Code. The home
// decides about every path, each time again. Here is only what makes it quick,
// and what makes sure that nobody writes over something they did not see.
export function configurationFolder(
  context: ExtensionContext,
  { home, root }: HomeWorkspace,
  host: FolderHost,
) {
  const { current, events } = host;
  let connected: Remote | undefined;
  // This home dropped. What it gave stays, until it is back or says goodbye.
  let away: Away | undefined;
  // A window that starts, and waits for its first connection.
  let starting: Away | undefined;
  // Goes up when an answer that is still on its way is about another moment.
  let generation = 0;
  const name = () => homeName(connected ?? starting ?? home);
  const returning = new Set<() => void>();

  const listings = folderListings();
  const bases = editorBases(
    context.workspaceState,
    "spook.folderBase." + root.toString() + "/",
    openDocument,
  );
  const saves = editorSaves();
  const droppedTexts = droppedText();
  const uploads = transfers(name);
  const saving = new Set<string>();
  // Files with an offer to compare on the screen.
  const conflicts = new Set<string>();
  // Saves and uploads whose answer got lost. The next one looks first.
  const unsure = new Map<string, Unanswered>();
  // When VS Code deleted which file. It does that before it replaces one.
  const deletions = new Map<string, number>();

  const owns = (uri: Uri) =>
    uri.scheme === scheme &&
    uri.authority.toLowerCase() === root.authority.toLowerCase() &&
    !uri.query &&
    !uri.fragment &&
    (uri.path === root.path || uri.path.startsWith(root.path + "/"));

  function relative(uri: Uri) {
    if (!owns(uri)) throw FileSystemError.FileNotFound(uri);
    return uri.path.slice(root.path.length + 1).replace(/\/$/, "");
  }

  const uriOf = (path: string) => (path ? Uri.joinPath(root, path) : root);

  function openDocument(path: string): TextDocument | undefined {
    return workspace.textDocuments.find(
      (doc) => !doc.isClosed && owns(doc.uri) && relative(doc.uri) === path,
    );
  }

  const documents = () =>
    workspace.textDocuments.filter((doc) => !doc.isClosed && owns(doc.uri));

  function unsavedBelow(path: string) {
    return documents().filter((doc) => {
      const file = relative(doc.uri);
      return doc.isDirty && (file === path || isBelow(file, path));
    });
  }

  // Who answers, and what an answer has to still be about when it arrives.
  function check({ remote, expected }: Held) {
    if (!workspace.isTrusted) throw FileSystemError.NoPermissions();
    if (remote !== connected || current() !== remote || expected !== generation)
      throw connected ? dropped() : waiting();
  }

  const dropped = () =>
    FileSystemError.Unavailable(
      t(
        "The connection dropped before this was done, and nothing changed on {0}. Try again.",
        name(),
      ),
    );

  function waiting() {
    if (away)
      return FileSystemError.Unavailable(
        t("{0} is not connected. Try again when it is back.", name()),
      );
    return FileSystemError.Unavailable(
      starting && starting.state !== "stopped"
        ? t(
            "Waiting for {0}. Its configuration folder opens when it answers.",
            name(),
          )
        : t("Connect to {0} to open its configuration folder.", name()),
    );
  }

  function refuseUntrusted() {
    if (!workspace.isTrusted)
      throw FileSystemError.NoPermissions(
        t(
          "Trust this workspace to open the configuration folder of {0}.",
          name(),
        ),
      );
  }

  async function session(): Promise<Held> {
    refuseUntrusted();
    // Never let a save wait for a home that may not come back.
    if (away) throw waiting();
    if (!connected) await host.startup?.();
    if (!connected || current() !== connected) throw waiting();
    return { remote: connected, expected: generation };
  }

  // Asks the home something. Its answer is only for the one who asked.
  async function ask<T>(question: (remote: Remote) => Promise<T>) {
    const held = await session();
    const answer = await question(held.remote);
    check(held);
    return answer;
  }

  // What the home refuses, the way VS Code reads errors.
  async function readable<T>(uri: Uri, work: Promise<T>) {
    try {
      return await work;
    } catch (error) {
      throw error instanceof Refused ? fileError(error, name(), uri) : error;
    }
  }

  // One list for everybody who asks at the same moment.
  const listing = new Map<string, Promise<void>>();
  let revision = 0;

  async function list(path: string) {
    const previous = listing.get(path);
    if (previous) return previous;
    const request = fetchList(path).finally(() => {
      if (listing.get(path) === request) listing.delete(path);
    });
    listing.set(path, request);
    return request;
  }

  async function fetchList(path: string) {
    while (true) {
      const started = revision;
      const marker = listings.get(path)?.marker;
      const [answer] = await ask((remote) =>
        listFolders(remote, [{ path, marker }]),
      );
      // Something changed from here in the meantime. This can be from before.
      if (started !== revision) continue;
      if ("refused" in answer) {
        listings.forget(path);
        throw answer.refused;
      }
      tell(take(answer));
      return;
    }
  }

  // The Explorer got to see nothing before. Tell it what is there.
  let blank = false;
  function take(listing: Parameters<typeof listings.take>[0]) {
    const changes = listings.take(listing);
    if (blank && !listing.path && listing.entries) {
      blank = false;
      for (const { name } of listing.entries)
        changes.push({ path: name, type: "created" });
    }
    return changes;
  }

  async function entriesOf(path: string) {
    refuseUntrusted();
    const known = listings.get(path);
    // While a home is away, what it showed before stays.
    if (known && (away || Date.now() - known.at < fresh)) return known;
    await list(path);
    return listings.get(path)!;
  }

  async function entryAt(path: string): Promise<Entry | undefined> {
    let folder = await entriesOf(parentOf(path));
    let entry = folder.entries.get(nameOf(path));
    if (entry && !away && !entry.folder && !entry.closed && !entry.marker) {
      // Moved or copied here a moment ago, and the home did not say yet how it
      // tells this file from a newer one.
      await list(parentOf(path));
      folder = await entriesOf(parentOf(path));
      entry = folder.entries.get(nameOf(path));
    }
    if (entry || !folder.cut) return entry;

    // More than the home lists. Ask for this one by itself.
    return ask((remote) => thereAt(remote, path));
  }

  async function existing(uri: Uri, path: string) {
    const entry = await entryAt(path);
    if (!entry) throw FileSystemError.FileNotFound(uri);
    if (entry.closed)
      throw FileSystemError.NoPermissions(closedReason(entry.closed));
    return entry;
  }

  function tell(changes: Difference[]) {
    if (!changes.length) return;
    const types = {
      created: FileChangeType.Created,
      changed: FileChangeType.Changed,
      deleted: FileChangeType.Deleted,
    };
    const found = changes.map(({ path, type }) => ({
      uri: uriOf(path),
      type: types[type],
    }));
    host.decorate(found.map(({ uri }) => uri));
    events.fire(found);
  }

  // Who looks at this folder. Nobody means no questions.
  const watches = new Set<object>();
  let focused = window.state.focused;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let polling = false;
  const watched = () =>
    focused && watches.size > 0 && workspace.isTrusted && !!connected;

  function schedule(delay = pollEvery) {
    clearTimeout(timer);
    if (!watched() || polling) return;
    timer = setTimeout(async () => {
      const started = Date.now();
      polling = true;
      try {
        await lookAgain();
      } catch {
        // No answer does not mean that something is gone.
      } finally {
        polling = false;
        schedule(Math.max(pollEvery, (Date.now() - started) * rest));
      }
    }, delay);
  }

  // One question about every folder somebody looked in, not about their files.
  async function lookAgain() {
    if (!connected || current() !== connected) return;
    const known = listings.all();
    if (!listings.has("")) known.unshift({ path: "", marker: "" });
    const started = revision;

    let asked = known.slice(0, mostListed);
    while (asked.length) {
      const answers = await ask((remote) => listFolders(remote, asked));
      if (started !== revision) return;

      const changes: Difference[] = [];
      const later = new Set<string>();
      for (const answer of answers) {
        if (!("refused" in answer)) changes.push(...take(answer));
        else if (answer.refused.reason === "busy") later.add(answer.path);
        else if (
          ["missing", "closed", "not_a_folder"].includes(answer.refused.reason)
        )
          listings.forget(answer.path);
      }
      tell(changes);

      // One answer holds as much as one large folder. The rest comes next.
      if (later.size === asked.length) return;
      asked = asked.filter(({ path }) => later.has(path));
    }
  }

  // The other side of the comparisons VS Code itself shows of this file. One in
  // a tab behind another is not on the screen.
  function comparedWith(path: string) {
    const originals = window.tabGroups.all.flatMap((group) =>
      group.tabs.flatMap(({ input, isActive }) =>
        isActive &&
        input instanceof TabInputTextDiff &&
        ["conflictResolution", "showModifications"].includes(
          input.original.scheme,
        ) &&
        owns(input.modified) &&
        relative(input.modified) === path
          ? [input.original.toString()]
          : [],
      ),
    );
    return workspace.textDocuments.filter(
      (doc) => !doc.isClosed && originals.includes(doc.uri.toString()),
    );
  }

  // The version somebody has in front of them, when that is the one the home has
  // now. Anything can read a newer one in the background. Only what is on the
  // screen says what somebody saw.
  async function comparedNow(path: string, doc: TextDocument) {
    if (!doc.isDirty || !comparedWith(path).length) return;
    let bytes: Uint8Array;
    try {
      bytes = await ask((remote) => readWhole(remote, path));
    } catch (error) {
      // The home says the same to the save itself, and better.
      if (error instanceof Refused) return;
      throw error;
    }
    for (const shown of comparedWith(path))
      if (await shows(shown, bytes, doc.encoding)) return digest(bytes);
    return;
  }

  // What the home has to have for this to be the change somebody meant. The
  // document is of an editor that saves.
  async function expectedAt(
    uri: Uri,
    path: string,
    options: { create: boolean; overwrite: boolean },
    saved: TextDocument | undefined,
    automatic: boolean,
  ): Promise<Expected> {
    const entry = await entryAt(path);
    if (!entry) {
      if (options.create) return { nothing: true };
      throw FileSystemError.FileNotFound(uri);
    }
    if (entry.closed)
      throw FileSystemError.NoPermissions(closedReason(entry.closed));
    if (entry.folder) throw FileSystemError.FileIsADirectory(uri);
    if (options.create && !options.overwrite)
      throw FileSystemError.FileExists(uri);

    if (!saved) return { marker: entry.marker! };

    await bases.shown(path, saved);
    // Auto Save is nobody's choice between the two versions.
    const chosen = automatic ? undefined : await comparedNow(path, saved);
    const base = chosen ?? (await bases.get(path));
    // An editor whose text comes from nobody knows where.
    if (!base) throw conflict(path);
    return { hash: base };
  }

  function changedMeanwhile() {
    return FileSystemError.NoPermissions(
      t(
        "This file changed on {0} after you opened it, so nothing was written.",
        name(),
      ),
    );
  }

  function conflict(path: string) {
    // Auto Save tries again and again. One offer is enough.
    if (!conflicts.has(path)) {
      conflicts.add(path);
      host.compare(folder, uriOf(path));
    }
    return changedMeanwhile();
  }

  // The home of a lost answer, once it is back. A question that took too long
  // still has its connection.
  function back(within = returnsWithin) {
    if (connected && current() === connected) return Promise.resolve(connected);
    return new Promise<Remote | undefined>((resolve) => {
      const done = () => {
        clearTimeout(limit);
        returning.delete(done);
        resolve(connected);
      };
      const limit = setTimeout(done, within);
      returning.add(done);
    });
  }

  // VS Code replaces a file by deleting the old one before it sends the new
  // one. When that one does not get there, somebody would have neither. The home
  // puts the old one back when it says no itself. This is for when it never got
  // to hear about the new one.
  async function replacing<T>(path: string, work: Promise<T>) {
    try {
      const result = await work;
      deletions.delete(path);
      return result;
    } catch (error) {
      const deleted = deletions.get(path);
      if (deleted) void putBack(path, deleted);
      throw error;
    }
  }

  async function putBack(path: string, deleted: number) {
    let there: boolean | undefined;
    try {
      const remote = await back(Math.max(0, deleted + keptFor - Date.now()));
      // Somebody tried again already. That one takes care of it now.
      if (saving.has(path) || deletions.get(path) !== deleted) return;
      if (remote) {
        if (!(await thereAt(remote, path))) await restoreDeleted(remote, path);
        there = !!(await thereAt(remote, path));
      }
    } catch {
      // Then nobody knows, and the message says so.
    }
    deletions.delete(path);
    revision++;
    void lookAgain().catch(() => undefined);
    if (there) return;

    void window.showWarningMessage(
      there === false
        ? t(
            "{0} is gone from {1}. VS Code deleted the old file first, and the new one did not arrive. Upload it again. With a full disk, the old one can be next to it, with .old- in its name.",
            path,
            name(),
          )
        : t(
            "VS Code deleted {0} to replace it, and the new file did not arrive. Look whether the old one is still on {1}.",
            path,
            name(),
          ),
    );
  }

  const unknown = () =>
    FileSystemError.Unavailable(
      t(
        "{0} did not answer, so this may or may not be done. Spook does not send it again. Look at how it is before you try again.",
        name(),
      ),
    );

  // Nobody knows what became of a change without an answer. Look, and never
  // send it again. What is there now can also be of somebody else: then there
  // is no yes or no.
  async function afterLost(
    error: unknown,
    finished: (remote: Remote) => Promise<boolean | undefined>,
  ) {
    const remote = await back();
    if (!remote) throw unknown();
    let done: boolean | undefined;
    try {
      done = await finished(remote);
    } catch {
      throw unknown();
    }
    if (done) return;
    // It can still be busy with something that takes long.
    if (done === undefined || code(error) === "timeout") throw unknown();
    throw dropped();
  }

  const thereAt = (remote: Remote, path: string, hash = false) =>
    lookAt(remote, path, hash).catch((error) => {
      if (error instanceof Refused && error.reason === "missing")
        return undefined;
      throw error;
    });

  async function writeFile(
    uri: Uri,
    bytes: Uint8Array,
    options: { create: boolean; overwrite: boolean },
  ) {
    const path = relative(uri);
    if (!path) throw FileSystemError.FileIsADirectory(uri);
    if (away)
      throw FileSystemError.Unavailable(
        t(
          "{0} is not connected, so this file is not saved. Your changes stay in the editor. Save again when it is back.",
          name(),
        ),
      );
    if (saving.has(path))
      throw FileSystemError.Unavailable(
        t("This file is still being saved. Try again in a moment."),
      );

    saving.add(path);
    try {
      const held = await session();
      const doc = openDocument(path);
      const save = doc && (await saves.wrote(path, doc, bytes));
      const saved = save ? doc : undefined;
      if (!saved) refuseUnsaved(path);

      let expected = await expectedAt(
        uri,
        path,
        options,
        saved,
        !!save?.automatic,
      );
      const base = saved && (await bases.get(path));
      const chosen = !!saved && "hash" in expected && expected.hash !== base;
      if (!chosen)
        expected = (await sentBefore(path, !!saved, base)) ?? expected;
      const existed = !("nothing" in expected);
      if (
        existed &&
        !saved &&
        env.uiKind === UIKind.Web &&
        !(await uploads.mayReplace(path))
      )
        throw FileSystemError.FileExists(
          t("{0} stays as it was.", nameOf(path)),
        );

      let written: Written;
      try {
        check(held);
        written = saved
          ? await uploads.save(held.remote, path, bytes, expected)
          : await uploads.upload(held.remote, path, bytes, expected, () => {
              check(held);
              refuseUnsaved(path);
            });
      } catch (error) {
        if (!lost(error)) throw refusedWrite(error, saved && path);
        written = await recover(path, bytes, error, !!saved, base);
      }
      await arrived(path, bytes, written, { existed, saved: !!saved });
    } finally {
      saving.delete(path);
    }
  }

  // Somebody would have to give up one of the two, and did not choose.
  function refuseUnsaved(path: string) {
    if (openDocument(path)?.isDirty) throw unsavedText(path);
  }

  const unsavedText = (path: string) =>
    FileSystemError.NoPermissions(
      t(
        "{0} has unsaved changes in an editor, so nothing was replaced or deleted. Save or revert those first, and try again.",
        nameOf(path),
      ),
    );

  // No answer is not a no. It can have been done.
  const lost = (error: unknown) =>
    code(error) === "disconnected" ||
    code(error) === "timeout" ||
    (code(error) === "error" && !connected);

  // The path is of a file that an editor saves.
  function refusedWrite(error: unknown, open?: string) {
    if (!(error instanceof Refused)) return error;
    // The next save has to know how the file is now, so VS Code can compare.
    revision++;
    void lookAgain().catch(() => undefined);
    if (open && error.reason === "changed") return conflict(open);
    if (open && error.reason === "gone")
      return FileSystemError.NoPermissions(
        t(
          "This file is gone from {0}, so nothing was written. Save again to put it back.",
          name(),
        ),
      );
    return error;
  }

  async function sentBefore(path: string, saved: boolean, base?: string) {
    const sent = unsure.get(path);
    if (!sent) return;
    // An editor did not see what something else sent to its file. The same goes
    // for a new editor, and for one that starts from another version by now.
    if (sent.saved !== saved || sent.closed || sent.base !== base) {
      unsure.delete(path);
      return;
    }
    const now = await ask((remote) => thereAt(remote, path, true));
    unsure.delete(path);
    // It arrived after all, so this one starts from what it sent itself.
    return now?.hash === sent.hash ? { hash: sent.hash } : undefined;
  }

  async function recover(
    path: string,
    bytes: Uint8Array,
    error: unknown,
    saved: boolean,
    base?: string,
  ): Promise<Written> {
    const hash = await digest(bytes);
    const sent: Unanswered = {
      hash,
      base,
      saved,
      closed: saved && !openDocument(path),
    };
    unsure.set(path, sent);
    let looked = false;
    let found: (Entry & { hash?: string }) | undefined;
    try {
      await afterLost(error, async (remote) => {
        found = await thereAt(remote, path, true);
        looked = true;
        return found?.hash === hash;
      });
    } catch (unknown) {
      sent.late = !looked;
      throw unknown;
    }
    unsure.delete(path);
    return {
      marker: found!.marker ?? "",
      changed: found!.changed,
      size: found!.size,
      hash,
    };
  }

  // The home is back after somebody was told that nobody knows whether their
  // save arrived. Look once, and never send it again.
  async function lookForLost() {
    for (const [path, sent] of [...unsure]) {
      if (!sent.saved || !sent.late) continue;
      const now = await ask((remote) => thereAt(remote, path, true));
      // Somebody saved again already, and that one says how it went.
      if (unsure.get(path) !== sent || saving.has(path)) continue;
      sent.late = false;

      if (now?.hash === sent.hash)
        void window.showInformationMessage(
          t("Saved {0} to {1}.", nameOf(path), name()) +
            " " +
            t("Spook checked it after the connection came back."),
        );
      // What somebody else put there says nothing about this save.
      else if (sent.base ? now?.hash === sent.base : !now)
        void window.showWarningMessage(
          nameOf(path) + " · " + dropped().message,
        );
    }
  }

  async function arrived(
    path: string,
    bytes: Uint8Array,
    { marker, changed, size, hash }: Written,
    { existed, saved }: { existed: boolean; saved: boolean },
  ) {
    unsure.delete(path);
    conflicts.delete(path);
    await (saved ? bases.wrote : bases.read)(path, hash, bytes);
    const link = knownAt(path)?.link;
    put(path, {
      name: nameOf(path),
      folder: false,
      size,
      changed,
      marker,
      ...(link && { link }),
    });
    tell([{ path, type: existed ? "changed" : "created" }]);
  }

  const knownAt = (path: string) =>
    listings.get(parentOf(path))?.entries.get(nameOf(path));

  function put(path: string, entry: Entry | undefined) {
    revision++;
    listings.put(path, entry);
  }

  async function read(uri: Uri) {
    const path = relative(uri);
    // Reading does not need the list, so a file that is open already does not
    // wait for one. It does say why something is closed.
    for (let again = 0; ; again++) {
      try {
        const held = await session();
        const bytes = await ask((remote) => readWhole(remote, path));
        const hash = await digest(bytes);
        check(held);
        await bases.read(path, hash, bytes);
        return bytes;
      } catch (error) {
        // Two halves of two versions are no file. Start over.
        const between = error instanceof Refused && error.reason === "changed";
        if (!between || again >= mostRereads) throw error;
      }
    }
  }

  async function readWhole(remote: Remote, path: string) {
    const first = await readPart(remote, path);
    const bytes = new Uint8Array(first.size);
    bytes.set(first.bytes);
    let offset = first.bytes.length;
    while (offset < first.size) {
      const next = await readPart(remote, path, offset, first.marker);
      if (!next.bytes.length) throw new Refused("changed");
      bytes.set(next.bytes, offset);
      offset += next.bytes.length;
    }
    return bytes;
  }

  async function change(
    held: Held,
    path: string,
    what: Change,
    finished: (remote: Remote) => Promise<boolean | undefined>,
  ) {
    try {
      check(held);
      await changePath(held.remote, path, what);
    } catch (error) {
      if (!lost(error)) throw refusedWrite(error);
      await afterLost(error, finished);
    }
  }

  async function make(uri: Uri) {
    const path = relative(uri);
    await change(
      await session(),
      path,
      { make: true },
      async (remote) => !!(await thereAt(remote, path))?.folder,
    );
    put(path, {
      name: nameOf(path),
      folder: true,
      size: 0,
      changed: Date.now(),
    });
    tell([{ path, type: "created" }]);
  }

  async function rename(from: Uri, to: Uri) {
    const path = relative(from);
    const target = relative(to);
    const held = await session();
    const entry = await existing(from, path);
    // VS Code takes unsaved text along to the new name, and would read the file
    // there as what that text started from.
    for (const doc of unsavedBelow(path)) await sameAsBefore(doc);

    await change(held, path, { rename: target }, async (remote) => {
      const [before, after] = [
        await thereAt(remote, path),
        await thereAt(remote, target),
      ];
      // Nothing says that what is over there now came from here.
      return before && !after ? false : undefined;
    });
    await bases.moved(path, target);
    for (const file of unsure.keys())
      if (file === path || isBelow(file, path)) unsure.delete(file);
    put(path, undefined);
    put(target, { ...entry, name: nameOf(target), marker: undefined });
    tell([
      { path, type: "deleted" },
      { path: target, type: "created" },
    ]);
  }

  async function sameAsBefore(doc: TextDocument) {
    const path = relative(doc.uri);
    await bases.shown(path, doc);
    const now = await ask((remote) => lookAt(remote, path, true));
    if (now.hash !== (await bases.get(path))) throw changedMeanwhile();
  }

  async function copy(from: Uri, to: Uri) {
    const path = relative(from);
    const target = relative(to);
    const held = await session();
    const entry = await existing(from, path);
    await change(held, path, { copy: target }, async (remote) => {
      // A copy takes its name once all of it is there.
      const after = await thereAt(remote, target, true);
      if (!after) return false;
      // A folder has no hash, so nobody can tell whose this one is.
      const before = await thereAt(remote, path, true);
      return (!!after.hash && after.hash === before?.hash) || undefined;
    });
    put(target, { ...entry, name: nameOf(target), marker: undefined });
    tell([{ path: target, type: "created" }]);
  }

  const notSeen = (path: string) =>
    FileSystemError.NoPermissions(
      t(
        "Spook cannot tell whether you have seen what {0} is now on {1}, so nothing was deleted. Look at it and try again.",
        path,
        name(),
      ),
    );

  function rememberDeletion(path: string) {
    const now = Date.now();
    for (const [old, when] of deletions)
      if (now - when > keptFor) deletions.delete(old);
    deletions.set(path, now);
  }

  async function remove(uri: Uri, recursive: boolean) {
    const path = relative(uri);
    const unsaved = droppedTexts.takeBack(path);
    if (unsaved.length) {
      await Promise.all(unsaved.map(({ again }) => again));
      throw unsavedText(unsaved[0].file);
    }

    const held = await session();
    const entry = await existing(uri, path);
    // Not everything that deletes a file says so first, and somebody can have
    // typed since.
    const [typing] = unsavedBelow(path);
    if (typing) throw unsavedText(relative(typing.uri));

    // VS Code asks before it looks, and that question can be open for long. A
    // yes is about what was on the screen, and not about what is here now.
    const saw = listings.saw(path, entry);
    if (saw === "something else") throw new Refused("changed");
    if (saw === "nothing") throw notSeen(path);

    const { folder, link, marker } = entry;
    const seen = { folder, ...(link && { link }), ...(marker && { marker }) };
    await change(held, path, { delete: seen, recursive }, async (remote) => {
      const now = await thereAt(remote, path);
      if (!now) return true;
      const same = now.folder === folder && now.marker === marker;
      return same ? false : undefined;
    });
    if (!entry.folder) rememberDeletion(path);
    put(path, undefined);
    tell([{ path, type: "deleted" }]);
  }

  async function stat(uri: Uri): Promise<FileStat> {
    const path = relative(uri);
    if (!path) return { type: FileType.Directory, ctime: 0, mtime: 0, size: 0 };
    const entry = await entryAt(path);
    if (!entry) throw FileSystemError.FileNotFound(uri);
    return {
      type: typeOf(entry),
      ctime: 0,
      mtime: entry.changed,
      size: entry.size,
      ...(entry.closed && { permissions: FilePermission.Readonly }),
    };
  }

  // VS Code never forgets that the folder of a window could not be opened: the
  // error stays next to it until the window starts over. So nothing is in it
  // yet, a notice in the Explorer says why, and the files come once they can.
  async function topEntries() {
    try {
      return await entriesOf("");
    } catch (error) {
      if (workspace.isTrusted && !waitsFor() && !lost(error)) throw error;
      const known = workspace.isTrusted ? listings.get("") : undefined;
      blank = !known;
      return known ?? { entries: new Map<string, Entry>() };
    }
  }

  // What keeps the files off the screen.
  function waitsFor(): "home" | "connection" | undefined {
    if (connected || listings.has("")) return;
    return starting && starting.state !== "stopped" ? "home" : "connection";
  }

  async function readDirectory(uri: Uri): Promise<[string, FileType][]> {
    const path = relative(uri);
    if (path) await existing(uri, path);
    const { entries } = await (path ? entriesOf(path) : topEntries());
    const visible = shown(path, entries);
    listings.show(path, visible);
    return visible.map((entry) => [entry.name, typeOf(entry)]);
  }

  function shown(path: string, entries: Map<string, Entry>) {
    const all = [...entries.values()];
    return host.hidesSystemFiles()
      ? all.filter((entry) => !isSystemFile(join(path, entry.name), entry))
      : all;
  }

  // Somebody changed whether the Explorer shows them.
  function systemFilesChanged() {
    const type = host.hidesSystemFiles() ? "deleted" : "created";
    const changes: Difference[] = [];
    for (const { path: folder } of listings.all())
      for (const entry of listings.get(folder)!.entries.values()) {
        const path = join(folder, entry.name);
        if (isSystemFile(path, entry)) changes.push({ path, type });
      }
    tell(changes);
  }

  function watch() {
    const watching = {};
    watches.add(watching);
    if (watches.size === 1) schedule();
    return new Disposable(() => {
      watches.delete(watching);
      if (!watches.size) clearTimeout(timer);
    });
  }

  function update(remote: Remote | undefined, dropped: Away | undefined) {
    const known = !!(away ?? connected);
    starting = dropped?.home === home ? dropped : undefined;
    if (starting && known) {
      // The text on the screen stays as it is. Every read and save looks at
      // the connection itself.
      connected = undefined;
      away = starting;
      generation++;
      clearTimeout(timer);
      return;
    }

    const mine = remote?.home === home ? remote : undefined;
    if (mine === connected && !away) return;
    connected = mine;
    away = undefined;
    generation++;
    if (mine) {
      for (const resolve of [...returning]) resolve();
      for (const doc of documents()) void bases.shown(relative(doc.uri), doc);
      // Files can have changed while the home was away.
      void lookAgain().catch(() => undefined);
      void lookForLost().catch(() => undefined);
      schedule();
    }
    if (!mine && known) goodbye();
  }

  // Signed out, or another home. What this one gave goes, apart from text
  // somebody typed and did not save.
  function goodbye() {
    clearTimeout(timer);
    const gone = [...(listings.get("")?.entries.keys() ?? [])];
    listings.clear();
    blank = true;
    bases.clear();
    deletions.clear();
    unsure.clear();
    const tabs = window.tabGroups.all.flatMap((group) =>
      group.tabs.filter(
        ({ input, isDirty }) =>
          !isDirty &&
          // A picture or a video is a custom editor.
          (input instanceof TabInputText || input instanceof TabInputCustom
            ? owns(input.uri)
            : input instanceof TabInputTextDiff &&
              (owns(input.original) || owns(input.modified))),
      ),
    );
    if (tabs.length)
      void window.tabGroups.close(tabs, true).then(undefined, () => undefined);
    tell(gone.map((path) => ({ path, type: "deleted" })));
  }

  const folder = {
    home,
    root,
    owns,
    update,
    watch,
    stat: (uri: Uri) => readable(uri, stat(uri)),
    readDirectory: (uri: Uri) => readable(uri, readDirectory(uri)),
    readFile: (uri: Uri) => readable(uri, read(uri)),
    writeFile: (...write: Parameters<typeof writeFile>) =>
      readable(write[0], replacing(relative(write[0]), writeFile(...write))),
    createDirectory: (uri: Uri) => readable(uri, make(uri)),
    rename: (from: Uri, to: Uri) =>
      readable(from, replacing(relative(to), rename(from, to))),
    copy: (from: Uri, to: Uri) =>
      readable(from, replacing(relative(to), copy(from, to))),
    delete: (uri: Uri, recursive: boolean) =>
      readable(uri, remove(uri, recursive)),

    waitsFor,
    systemFilesChanged,
    // What the home said about it already.
    known: (uri: Uri) => knownAt(relative(uri)),
    // How many of the things in this folder there are, when that is not all.
    cutAt(uri: Uri) {
      const path = relative(uri);
      const listing = listings.get(path);
      return listing?.cut ? shown(path, listing.entries).length : undefined;
    },
    // The home that gets a save of this file.
    destination(uri: Uri) {
      return owns(uri) && connected && current() === connected
        ? connected
        : undefined;
    },
    unsaved: () => documents().some((doc) => doc.isDirty),

    documentOpened(doc: TextDocument) {
      if (owns(doc.uri)) void bases.shown(relative(doc.uri), doc);
    },
    documentChanged(doc: TextDocument) {
      if (!owns(doc.uri)) return;
      saves.changed(relative(doc.uri), doc);
      void bases.shown(relative(doc.uri), doc);
    },
    documentSaving(doc: TextDocument, automatic: boolean) {
      if (owns(doc.uri)) saves.begins(relative(doc.uri), doc, automatic);
    },
    async documentSaved(doc: TextDocument) {
      if (!owns(doc.uri)) return;
      const path = relative(doc.uri);
      saves.over(path);
      droppedTexts.saved(path);
      if (await bases.savedOtherText(path, doc))
        tell([{ path, type: "changed" }]);
    },
    documentClosed(doc: TextDocument) {
      if (!owns(doc.uri)) return;
      const path = relative(doc.uri);
      if (openDocument(path)) return;
      saves.over(path);
      void bases.closed(path);
      conflicts.delete(path);
      const sent = unsure.get(path);
      if (sent) sent.closed = true;
    },
    // VS Code deletes these, or puts something else in their place.
    filesGoing(uris: readonly Uri[]) {
      for (const uri of uris) {
        if (!owns(uri)) continue;
        const path = relative(uri);
        const unsaved = unsavedBelow(path);
        droppedTexts.announced(
          path,
          new Map(unsaved.map((doc) => [relative(doc.uri), doc])),
        );
      }
    },
    windowFocused(value: boolean) {
      if (focused === value) return;
      focused = value;
      // Somebody who comes back wants to see how it is now.
      schedule(0);
    },
    dispose() {
      clearTimeout(timer);
      watches.clear();
    },
  };
  return folder;
}

// Home Assistant follows links, and the home already judged where this one
// goes. So the checks read what it leads to, like Home Assistant does.
const typeOf = ({ folder }: Entry) =>
  folder ? FileType.Directory : FileType.File;
