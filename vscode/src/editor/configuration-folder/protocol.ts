import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { mapping, sha256 } from "../../protocol/values.ts";
import { requireSpook } from "../too-old.ts";

// What one message holds, in bytes of the file.
export const part = 512 * 1024;
// What the home lists in one request.
export const listed = 200;
// The files the home reads in one request.
export const readAtOnce = 100;
// MAX_PATH in writing/config_folder.py.
export const longestPath = 1024;

export type Entry = {
  name: string;
  folder: boolean;
  size: number;
  changed: number;
  // Changes with a file. A folder keeps it, whatever comes or goes in there.
  marker?: string;
  // Why the home keeps it closed. There is no way to what is in it.
  closed?: string;
  link?: boolean;
};

export type FolderListing = {
  path: string;
  marker: string;
  // Not there when nothing changed.
  entries?: Entry[];
  // More than the home lists.
  cut?: boolean;
};

export type WriteResult = {
  marker: string;
  changed: number;
  size: number;
  hash: string;
};

// What the person saw in the place they write to. Or that nothing is there,
// because VS Code deleted the file the home keeps under this name.
export type ExpectedFile =
  | { nothing: true }
  | { hash: string }
  | { marker?: string }
  | { aside: string };

export type Change =
  | { make: true }
  | { rename: string; aside?: string }
  | { copy: string; aside?: string }
  // What the person saw there when they said yes.
  | {
      delete: { folder: boolean; link?: boolean; marker?: string };
      recursive: boolean;
    };

// The home does not do this, and says why. It never says the path.
export class Refused extends Error {
  readonly reason: string;
  readonly why?: string;

  constructor(reason: string, why?: string) {
    super(reason);
    this.reason = reason;
    this.why = why;
  }
}

// A home that is too busy says nothing about the file.
export const aboutThisFile = (error: unknown): error is Refused =>
  error instanceof Refused && error.reason !== "busy";

export const invalidAnswer = () =>
  new Error(t("Home Assistant gave an answer Spook cannot read."));

function refusal(result: Record<string, unknown>) {
  if (typeof result.refused !== "string") return;
  return new Refused(
    result.refused,
    typeof result.why === "string" ? result.why : undefined,
  );
}

async function ask(
  remote: Remote,
  command: string,
  fields: Record<string, unknown>,
) {
  requireSpook(remote, "editor.folder", "files");
  const result = await remote.client.request<unknown>(
    "spook/editor/folder_" + command,
    fields,
  );
  if (!mapping(result)) throw invalidAnswer();
  const refused = refusal(result);
  if (refused) throw refused;
  return result;
}

// A name is one step below a folder, whatever the home says.
function isEntry(value: unknown): value is Entry {
  return (
    mapping(value) &&
    typeof value.name === "string" &&
    value.name !== "" &&
    value.name !== "." &&
    value.name !== ".." &&
    !value.name.includes("/") &&
    typeof value.folder === "boolean" &&
    typeof value.size === "number" &&
    typeof value.changed === "number" &&
    (value.marker === undefined || typeof value.marker === "string") &&
    (value.closed === undefined || typeof value.closed === "string")
  );
}

export async function listFolders(
  remote: Remote,
  folders: { path: string; marker?: string }[],
): Promise<(FolderListing | { path: string; refused: Refused })[]> {
  const { folders: answers } = await ask(remote, "list", { folders });
  if (!Array.isArray(answers) || answers.length !== folders.length)
    throw invalidAnswer();

  return answers.map((answer: unknown, index) => {
    const { path } = folders[index];
    if (!mapping(answer)) throw invalidAnswer();
    const refused = refusal(answer);
    if (refused) return { path, refused };

    const { marker, entries, cut } = answer;
    if (
      typeof marker !== "string" ||
      (entries !== undefined &&
        !(Array.isArray(entries) && entries.every(isEntry)))
    )
      throw invalidAnswer();
    return { path, marker, entries, cut: cut === true };
  });
}

// What one path is now, with the hash of a file when asked.
export async function lookAt(remote: Remote, path: string, hash = false) {
  const { entry } = await ask(remote, "look", { path, ...(hash && { hash }) });
  // The folder itself has no name.
  if (!mapping(entry) || (path && !isEntry(entry))) throw invalidAnswer();
  return entry as Entry & { hash?: string };
}

export async function thereAt(remote: Remote, path: string, hash = false) {
  try {
    return await lookAt(remote, path, hash);
  } catch (error) {
    if (error instanceof Refused && error.reason === "missing") return;
    throw error;
  }
}

type AskedPart = { path: string; offset?: number; marker?: string };
export type FilePart = { marker: string; size: number; bytes: Uint8Array };

// A part of each file, or why there is none. An answer holds about as much as
// one large file: the home is too busy for what comes after that.
export async function readParts(
  remote: Remote,
  files: AskedPart[],
): Promise<(FilePart | Refused)[]> {
  const { files: answers } = await ask(remote, "read", { files });
  if (!Array.isArray(answers) || answers.length !== files.length)
    throw invalidAnswer();

  return answers.map((answer: unknown) => {
    if (!mapping(answer)) throw invalidAnswer();
    const refused = refusal(answer);
    if (refused) return refused;

    const { marker, size, data } = answer;
    if (
      typeof marker !== "string" ||
      typeof size !== "number" ||
      typeof data !== "string"
    )
      throw invalidAnswer();
    return { marker, size, bytes: fromBase64(data) };
  });
}

export async function readPart(remote: Remote, asked: AskedPart) {
  const [part] = await readParts(remote, [asked]);
  if (part instanceof Refused) throw part;
  return part;
}

export async function readWhole(remote: Remote, path: string) {
  return readRest(remote, path, await readPart(remote, { path }));
}

// The parts after the first one, for the whole file.
export async function readRest(
  remote: Remote,
  path: string,
  first: FilePart,
  signal?: AbortSignal,
) {
  const { marker, size } = first;
  const bytes = new Uint8Array(size);
  bytes.set(first.bytes);
  let offset = first.bytes.length;
  while (offset < size) {
    signal?.throwIfAborted();
    const next = await readPart(remote, { path, offset, marker });
    if (!next.bytes.length) throw new Refused("changed");
    bytes.set(next.bytes, offset);
    offset += next.bytes.length;
  }
  return bytes;
}

function writeResult(result: Record<string, unknown>): WriteResult {
  const { marker, changed, size, hash } = result;
  if (
    typeof marker !== "string" ||
    typeof changed !== "number" ||
    typeof size !== "number" ||
    typeof hash !== "string"
  )
    throw invalidAnswer();
  return { marker, changed, size, hash };
}

export async function writeWhole(
  remote: Remote,
  path: string,
  bytes: Uint8Array,
  expected: ExpectedFile,
) {
  return writeResult(
    await ask(remote, "write", { path, data: toBase64(bytes), expected }),
  );
}

// A file that does not fit in one message. The home writes the parts next to
// the file, and it becomes the file once all of them are there.
export async function startUpload(
  remote: Remote,
  path: string,
  size: number,
  expected: ExpectedFile,
) {
  const aside = "aside" in expected && { aside: expected.aside };
  const { upload } = await ask(remote, "upload", {
    step: { start: path, size, ...aside },
  });
  if (typeof upload !== "string") throw invalidAnswer();
  return upload;
}

export async function addPart(
  remote: Remote,
  key: string,
  offset: number,
  bytes: Uint8Array,
) {
  await ask(remote, "upload", {
    step: { add: key, offset, data: toBase64(bytes) },
  });
}

export async function finishUpload(
  remote: Remote,
  key: string,
  expected: ExpectedFile,
) {
  return writeResult(
    await ask(remote, "upload", { step: { finish: key, expected } }),
  );
}

export async function stopUpload(remote: Remote, key: string) {
  await ask(remote, "upload", { step: { stop: key } });
}

// What VS Code deleted for a file that did not arrive. The home still has it for
// a while, and does not need room to give it back.
export async function restoreDeleted(remote: Remote, aside: string) {
  await ask(remote, "upload", { step: { restore: aside } });
}

// Until the home hears this, nobody can ask for the file. It would give it back
// by itself.
export async function receivedDeleted(remote: Remote, aside: string) {
  await ask(remote, "upload", { step: { received: aside } });
}

export type Changed = {
  // Of what is in the new place.
  marker?: string;
  // The name the home keeps a deleted file under. What replaces it says so
  // with this name.
  aside?: string;
};

export async function changePath(
  remote: Remote,
  path: string,
  change: Change,
): Promise<Changed> {
  const { marker, aside } = await ask(remote, "change", { path, change });
  return {
    marker: typeof marker === "string" ? marker : undefined,
    aside: typeof aside === "string" ? aside : undefined,
  };
}

export type FolderMatch = {
  path: string;
  line: number;
  start: number;
  end: number;
  preview: string;
};

export async function searchFolder(
  remote: Remote,
  query: string,
  skip: string[],
) {
  const { matches, cut, unread } = await ask(remote, "search", {
    query,
    ...(skip.length && { skip }),
  });
  if (
    !Array.isArray(matches) ||
    !matches.every(
      (match) =>
        mapping(match) &&
        typeof match.path === "string" &&
        typeof match.preview === "string" &&
        [match.line, match.start, match.end].every(Number.isSafeInteger),
    )
  )
    throw invalidAnswer();
  return {
    matches: matches as FolderMatch[],
    cut: cut === true,
    unread: typeof unread === "number" ? unread : 0,
  };
}

export function digest(bytes: Uint8Array) {
  return sha256(bytes.slice());
}

function fromBase64(data: string) {
  let text: string;
  try {
    text = atob(data);
  } catch {
    throw invalidAnswer();
  }
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

function toBase64(bytes: Uint8Array) {
  // A call takes a limited number of arguments.
  const step = 0x8000;
  let text = "";
  for (let i = 0; i < bytes.length; i += step)
    text += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(text);
}
