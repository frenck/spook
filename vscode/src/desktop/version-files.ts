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
  overLimit,
  versionLimit,
  type HistoryItem,
  type Limits,
  type Version,
  type VersionStore,
} from "../editor/drafts/history/versions.ts";
import { withHomeLock } from "./home-lock.ts";

const compress = promisify(gzip);
const decompress = promisify(gunzip);

export const historyKey = "spook.history";

// Every home has a key and a folder of its own, both random. Without its key,
// a folder is only noise. Homes, items and accounts are never in a file name.
type Entry = { folder: string; key: string; account: string };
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

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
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
    if (!saved) return {};
    try {
      return JSON.parse(saved);
    } catch {
      // Nothing can be read without its keys. Start over.
      return {};
    }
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
  ) {
    const { at } = content.version;
    const text = await compress(JSON.stringify(content));
    const size = nonceSize + text.length + tagSize;
    const name = `${at}-${size}-${randomUUID()}`;
    const nonce = crypto.getRandomValues(new Uint8Array(nonceSize));
    const data = await crypto.subtle.encrypt(
      sealed(folder, name, nonce),
      key,
      text,
    );

    // Nobody ever sees half a file, also not after a crash.
    const path = join(root, entry.folder, folder);
    const partial = join(path, `new-${Date.now()}-${randomUUID()}`);
    try {
      await writeFile(partial, Buffer.concat([nonce, Buffer.from(data)]), {
        mode: 0o600,
      });
      await rename(partial, join(path, name));
    } catch (error) {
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
    return JSON.parse((await decompress(text)).toString());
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
    const kept = [];
    for (const { folder } of Object.values(await read())) {
      for (const item of await names(join(root, folder))) {
        const path = join(folder, item);
        for (const file of await versionsIn(join(root, path)))
          kept.push({ ...file, item: path });
      }
    }
    for (const { item, name } of overLimit(kept, limits))
      await remove(item, name);
  }

  async function removeUnfinished(path: string) {
    for (const name of await names(join(root, path))) {
      const [, at] = unfinishedName.exec(name) ?? [];
      if (at && Date.now() - Number(at) > unfinished) await remove(path, name);
    }
  }

  return {
    lasting: true,

    async signedIn(home, account) {
      // From here on nobody sees what another account left, whatever happens
      // to the rest of this.
      accounts.set(home, account);
      if ((await read())[home]?.account !== account)
        await change((entries) => {
          if (entries[home]?.account === account) return;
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
      const items = [];
      for (const folder of entry ? await names(join(root, entry.folder)) : []) {
        const {
          found: [content],
        } = await newest(entry!, folder, 1);
        if (content)
          items.push({ item: content.item, newest: content.version });
      }
      return items;
    },

    // These stay when a tab closes.
    async drop() {},

    async forget(home) {
      accounts.delete(home);
      const entry = (await read())[home];
      if (!entry) return;

      const [locked, removed] = await Promise.allSettled([
        change((entries) => {
          delete entries[home];
        }),
        remove(entry.folder),
      ]);
      // Without its key, a file that stayed behind cannot be read.
      if (locked.status === "rejected" && removed.status === "rejected")
        throw locked.reason;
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
    async clear() {
      await memory.clear();
      await files.clear();
    },
  };
}
