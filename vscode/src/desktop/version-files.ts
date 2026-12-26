import { randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";

import type { SecretStorage } from "vscode";

import {
  diskLimits,
  type HistoryItem,
  type Limits,
  overLimit,
  type Version,
  versionLimit,
  type VersionStore,
} from "../editor/drafts/history/versions.ts";
import { errorCode, mapping, readMapping } from "../protocol/values.ts";
import { withHomeLock } from "./home-lock.ts";

const compress = promisify(gzip);
const decompress = promisify(gunzip);

export const historyKey = "spook.history";

// Every home has a key and a folder of its own, both random. Without its key,
// a folder is only noise. Homes, items and accounts are never in a file name.
type Entry = {
  folder: string;
  key: string;
  account: string;
  // These stay out of sight until this account signed in again.
  hidden?: true;
};
type Entries = Record<string, Entry>;
type Secrets = Pick<SecretStorage, "get" | "store" | "delete">;
type Content = { item: HistoryItem; version: Version };

const nonceSize = 12;
const tagSize = 16;
// When it was saved, how large the file is, and something to keep versions of
// two windows apart.
const versionName = /^(\d{13})-(\d+)-[\da-f-]{36}$/;
const unfinishedName = /^new-(\d{13})-[\da-f-]{36}$/;
// A window that writes a file for this long has crashed.
const unfinished = 60 * 60 * 1000;

// Only Spook has the key to write one, so a look at its outline is enough.
const isContent = (value: unknown): value is Content =>
  mapping(value) && mapping(value.item) && mapping(value.version);

function missing(error: unknown) {
  return errorCode(error) === "ENOENT";
}

async function names(folder: string) {
  try {
    return await readdir(folder);
  } catch (error) {
    if (missing(error)) return [];
    throw error;
  }
}

async function versionsIn(folder: string) {
  return (await names(folder)).flatMap((name) => {
    const [, at, size] = versionName.exec(name) ?? [];
    return at ? [{ name, at: Number(at), size: Number(size) }] : [];
  });
}

async function derived(
  { key }: Entry,
  use: "files" | "names",
  algorithm: AesKeyGenParams | HmacKeyGenParams,
  usages: KeyUsage[],
) {
  const { subtle } = crypto;
  const secret = Buffer.from(key, "base64");
  const base = await subtle.importKey("raw", secret, "HKDF", false, [
    "deriveKey",
  ]);
  return subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(),
      info: Buffer.from("spook history " + use),
    },
    base,
    algorithm,
    false,
    usages,
  );
}

function fileKey(entry: Entry) {
  return derived(entry, "files", { name: "AES-GCM", length: 256 }, [
    "encrypt",
    "decrypt",
  ]);
}

async function itemFolder(entry: Entry, { ref, key }: HistoryItem) {
  const secret = await derived(
    entry,
    "names",
    { name: "HMAC", hash: "SHA-256", length: 256 },
    ["sign"],
  );
  const item = Buffer.from(JSON.stringify([ref.kind, key]));
  const signature = await crypto.subtle.sign("HMAC", secret, item);
  return Buffer.from(signature).toString("hex");
}

// Bound to its place, so a file that moved or was renamed cannot be read.
function sealed(folder: string, name: string, nonce: Uint8Array<ArrayBuffer>) {
  return {
    name: "AES-GCM",
    iv: nonce,
    additionalData: Buffer.from(folder + "/" + name),
  };
}

// The history of saves on this computer. One file for each version, so two
// windows that save at the same moment never write the same file.
export function versionFiles(
  root: string,
  secrets: Secrets,
  limits: Limits = diskLimits,
): VersionStore {
  const accounts = new Map<string, string>();

  async function read(): Promise<Entries> {
    const saved = await secrets.get(historyKey);
    // Without its key, no version can be read. Start over. An entry that looks
    // wrong stays: `forget` needs it to find the files.
    return ((saved && readMapping(saved)) || {}) as Entries;
  }

  // All homes share one secret, and so do all windows.
  function change(apply: (entries: Entries) => void) {
    return withHomeLock(async () => {
      const entries = await read();
      apply(entries);
      if (Object.keys(entries).length)
        await secrets.store(historyKey, JSON.stringify(entries));
      else await secrets.delete(historyKey);
    });
  }

  // Read it every time, as another window can sign out at any moment.
  async function entryOf(home: string) {
    const entry = (await read())[home];
    if (entry?.hidden) return;
    const account = accounts.get(home);
    if (account === undefined || entry?.account === account) return entry;
  }

  // Folders without a key are left from a sign-out that could not delete them,
  // or that happened in another VS Code profile.
  async function sweep() {
    const folders = await names(root);
    // Read the keys last. A folder is only made after its key was saved.
    const known = new Set(
      Object.values(await read()).map(({ folder }) => folder),
    );
    for (const folder of folders) if (!known.has(folder)) await remove(folder);
  }

  function remove(...path: string[]) {
    return rm(join(root, ...path), { recursive: true, force: true });
  }

  async function write(
    entry: Entry,
    folder: string,
    key: CryptoKey,
    content: Content,
    id: string = randomUUID(),
  ) {
    const { at } = content.version;
    const text = await compress(JSON.stringify(content));
    const size = nonceSize + text.length + tagSize;
    const name = `${at}-${size}-${id}`;
    const nonce = crypto.getRandomValues(new Uint8Array(nonceSize));
    const data = await crypto.subtle.encrypt(
      sealed(folder, name, nonce),
      key,
      text,
    );

    // No window ever sees half a file, also not after a crash.
    const path = join(root, entry.folder, folder);
    const partial = join(path, `new-${Date.now()}-${randomUUID()}`);
    try {
      await writeFile(partial, Buffer.concat([nonce, Buffer.from(data)]), {
        mode: 0o600,
      });
      await rename(partial, join(path, name));
    } catch (error) {
      // What stays behind goes with a later save.
      await rm(partial, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async function open(
    entry: Entry,
    folder: string,
    key: CryptoKey,
    name: string,
  ): Promise<Content> {
    const data = await readFile(join(root, entry.folder, folder, name));
    const nonce = new Uint8Array(data.subarray(0, nonceSize));
    const text = await crypto.subtle.decrypt(
      sealed(folder, name, nonce),
      key,
      data.subarray(nonceSize),
    );
    const content = readMapping((await decompress(text)).toString());
    if (!isContent(content)) throw new Error("This is no version");
    return content;
  }

  async function newest(entry: Entry, folder: string, limit: number) {
    const key = await fileKey(entry);
    const files = await versionsIn(join(root, entry.folder, folder));
    files.sort((left, right) => right.at - left.at);

    const found: Content[] = [];
    let unreadable = 0;
    for (const { name } of files) {
      if (found.length === limit) break;
      try {
        found.push(await open(entry, folder, key, name));
      } catch (error) {
        // Another window can have cleaned up in the meantime.
        if (!missing(error)) unreadable++;
      }
    }
    return { found, unreadable };
  }

  async function trim() {
    for (const { item, name } of overLimit(await everyFile(), limits))
      await remove(item, name);
  }

  async function removeUnfinished(path: string) {
    for (const name of await names(join(root, path))) {
      const [, at] = unfinishedName.exec(name) ?? [];
      if (at && Date.now() - Number(at) > unfinished) await remove(path, name);
    }
  }

  // Moves one file at a time, so nothing ever counts twice and pushes out the
  // versions of another home. A copy keeps the ID of its file: the window that
  // starts this again after a crash writes the same file, and not one more.
  async function move(old: Entry, kept: Entry, into: string) {
    const [oldKey, key] = await Promise.all([fileKey(old), fileKey(kept)]);
    for (const folder of await names(join(root, old.folder)))
      for (const { name } of await versionsIn(join(root, old.folder, folder))) {
        const content = await open(old, folder, oldKey, name).catch(
          (error: unknown) => {
            // A damaged file could not be shown before either. One the disk does
            // not give now can still be fine.
            if (mapping(error) && error.syscall && !missing(error)) throw error;
            return undefined;
          },
        );
        if (!content) continue;

        const item = { ...content.item, home: into };
        const target = await itemFolder(kept, item);
        const path = join(root, kept.folder, target);
        await mkdir(path, { recursive: true, mode: 0o700 });
        await write(kept, target, key, { ...content, item }, name.slice(-36));
        await remove(old.folder, folder, name);
      }
  }

  async function everyFile() {
    const files = [];
    for (const { folder } of Object.values(await read()))
      for (const item of await names(join(root, folder))) {
        const path = join(folder, item);
        for (const file of await versionsIn(join(root, path)))
          files.push({ ...file, item: path });
      }
    return files;
  }

  async function forget(home: string) {
    accounts.delete(home);
    const entry = (await read())[home];
    if (!entry) return;

    const [locked, removed] = await Promise.allSettled([
      change((entries) => {
        // Another window can have signed in with another account by now.
        if (entries[home]?.folder === entry.folder) delete entries[home];
      }),
      remove(entry.folder),
    ]);
    // Without its key, a file that stayed behind cannot be read.
    if (locked.status === "rejected" && removed.status === "rejected")
      throw locked.reason;
  }

  return {
    lasting: true,

    async crowded(from, into) {
      const entries = await read();
      const [old, kept] = [entries[from], entries[into]];
      if (!old || !kept) return 0;

      const files = await everyFile();
      const targets = new Map<string, string>();
      for (const folder of await names(join(root, old.folder))) {
        const { found } = await newest(old, folder, 1);
        for (const { item } of found)
          targets.set(
            join(old.folder, folder),
            join(kept.folder, await itemFolder(kept, item)),
          );
      }
      const together = files.map((file) => ({
        ...file,
        item: targets.get(file.item) ?? file.item,
      }));
      return (
        overLimit(together, limits).length - overLimit(files, limits).length
      );
    },

    async adopt(from, into) {
      const { [from]: old, [into]: kept } = await read();
      if (!old) return;
      if (!kept) throw new Error("This home keeps no versions yet");
      await move(old, kept, into);
      await forget(from);
      await trim();
    },

    async signedIn(home, account) {
      // From here on this account does not see what another one left, whatever
      // happens to the rest of this.
      accounts.set(home, account);
      const kept = (await read())[home];
      if (kept?.account !== account || kept.hidden)
        await change((entries) => {
          if (entries[home]?.account === account) {
            delete entries[home].hidden;
            return;
          }

          const key = crypto.getRandomValues(new Uint8Array(32));
          entries[home] = {
            folder: randomUUID(),
            key: Buffer.from(key).toString("base64"),
            account,
          };
        });
      await sweep();
    },

    async add(item, versions) {
      const entry = await entryOf(item.home);
      if (!entry) return false;

      const folder = await itemFolder(entry, item);
      const path = join(entry.folder, folder);
      await mkdir(join(root, path), { recursive: true, mode: 0o700 });
      const key = await fileKey(entry);
      for (const version of versions)
        await write(entry, folder, key, { item, version });

      // Another window can have signed out while this was being written.
      if ((await entryOf(item.home))?.key !== entry.key) {
        await remove(entry.folder);
        return false;
      }
      // The version is there. A later save cleans up what this one could not.
      await trim()
        .then(() => removeUnfinished(path))
        .catch(() => undefined);
      return true;
    },

    async list(item, limit = versionLimit) {
      const entry = await entryOf(item.home);
      if (!entry) return { versions: [], unreadable: 0 };
      const { found, unreadable } = await newest(
        entry,
        await itemFolder(entry, item),
        limit,
      );
      return { versions: found.map(({ version }) => version), unreadable };
    },

    async items(home) {
      const entry = await entryOf(home);
      if (!entry) return [];
      const items = [];
      for (const folder of await names(join(root, entry.folder))) {
        const { found } = await newest(entry, folder, 1);
        for (const { item, version } of found)
          items.push({ item, newest: version });
      }
      return items;
    },

    // These stay when a tab closes.
    async drop() {},

    forget,

    async hide(home) {
      if ((await read())[home])
        await change((entries) => {
          if (entries[home]) entries[home].hidden = true;
        });
    },

    async clear() {
      async function removeKeys() {
        // While this is off, every window comes here when it starts.
        if (!(await secrets.get(historyKey))) return;
        await change((entries) => {
          for (const home of Object.keys(entries)) delete entries[home];
        });
      }

      const [locked, removed] = await Promise.allSettled([
        removeKeys(),
        rm(root, { recursive: true, force: true }),
      ]);
      if (locked.status === "rejected" && removed.status === "rejected")
        throw locked.reason;
    },
  };
}

// A remote window keeps its versions in memory, but shares its sign-ins with
// the other windows on this computer. So it signs out for them as well.
export function beside(
  memory: VersionStore,
  files: VersionStore,
): VersionStore {
  return {
    ...memory,
    async signedIn(home, account) {
      await memory.signedIn(home, account);
      await files.signedIn(home, account);
    },
    async forget(home) {
      await memory.forget(home);
      await files.forget(home);
    },
    async hide(home) {
      await memory.forget(home);
      await files.hide?.(home);
    },
    crowded: files.crowded,
    adopt: files.adopt,
    async clear() {
      await memory.clear();
      await files.clear();
    },
  };
}
