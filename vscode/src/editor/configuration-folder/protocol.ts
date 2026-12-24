import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { requireSpook } from "../too-old.ts";

// What one message holds, in bytes of the file.
export const part = 512 * 1024;
// What the home lists in one request.
export const listed = 200;

export type Entry = {
  name: string;
  folder: boolean;
  size: number;
  changed: number;
  // Changes with the file. A folder has none.
  marker?: string;
  // Why the home keeps it closed. Nobody gets to what is in it.
  closed?: string;
  link?: boolean;
};

export type Listing =
  | { path: string; marker: string; entries?: Entry[]; cut?: boolean }
  | { path: string; refused: Refused };

export type Written = {
  marker: string;
  changed: number;
  size: number;
  hash: string;
};

// What somebody saw in the place they write to.
export type Expected =
  { nothing: true } | { hash: string } | { marker: string };

export type Change =
  | { make: true }
  | { rename: string }
  | { copy: string }
  // What somebody saw there when they said yes.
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

const invalid = () =>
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
  if (!mapping(result)) throw invalid();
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
): Promise<Listing[]> {
  const { folders: answers } = await ask(remote, "list", { folders });
  if (!Array.isArray(answers) || answers.length !== folders.length)
    throw invalid();

  return answers.map((answer: unknown, index): Listing => {
    const { path } = folders[index];
    if (!mapping(answer)) throw invalid();
    const refused = refusal(answer);
    if (refused) return { path, refused };

    const { marker, entries, cut } = answer;
    if (
      typeof marker !== "string" ||
      (entries !== undefined &&
        !(Array.isArray(entries) && entries.every(isEntry)))
    )
      throw invalid();
    return { path, marker, entries, cut: cut === true };
  });
}

// What one path is now, with the hash of a file when asked.
export async function lookAt(remote: Remote, path: string, hash = false) {
  const { entry } = await ask(remote, "look", { path, ...(hash && { hash }) });
  // The folder itself has no name.
  if (!mapping(entry) || (path && !isEntry(entry))) throw invalid();
  return entry as Entry & { hash?: string };
}

export async function readPart(
  remote: Remote,
  path: string,
  offset = 0,
  marker?: string,
) {
  const result = await ask(remote, "read", {
    path,
    ...(offset && { offset }),
    ...(marker !== undefined && { marker }),
  });
  if (
    typeof result.marker !== "string" ||
    typeof result.size !== "number" ||
    typeof result.data !== "string"
  )
    throw invalid();
  return {
    marker: result.marker,
    size: result.size,
    bytes: fromBase64(result.data),
  };
}

function written(result: Record<string, unknown>): Written {
  const { marker, changed, size, hash } = result;
  if (
    typeof marker !== "string" ||
    typeof changed !== "number" ||
    typeof size !== "number" ||
    typeof hash !== "string"
  )
    throw invalid();
  return { marker, changed, size, hash };
}

export async function writeWhole(
  remote: Remote,
  path: string,
  bytes: Uint8Array,
  expected: Expected,
) {
  return written(
    await ask(remote, "write", { path, data: toBase64(bytes), expected }),
  );
}

// A file that does not fit in one message. The home writes the parts next to
// the file, and it becomes the file once all of them are there.
export async function startUpload(remote: Remote, path: string, size: number) {
  const { upload } = await ask(remote, "upload", {
    step: { start: path, size },
  });
  if (typeof upload !== "string") throw invalid();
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
  expected: Expected,
) {
  return written(
    await ask(remote, "upload", { step: { finish: key, expected } }),
  );
}

export async function stopUpload(remote: Remote, key: string) {
  await ask(remote, "upload", { step: { stop: key } });
}

// What VS Code deleted for a file that did not arrive. The home still has it for
// a while, and does not need room to give it back.
export async function restoreDeleted(remote: Remote, path: string) {
  await ask(remote, "upload", { step: { restore: path } });
}

export async function changePath(remote: Remote, path: string, change: Change) {
  await ask(remote, "change", { path, change });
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
    throw invalid();
  return {
    matches: matches as FolderMatch[],
    cut: cut === true,
    unread: typeof unread === "number" ? unread : 0,
  };
}

export async function digest(bytes: Uint8Array) {
  const hash = await crypto.subtle.digest("SHA-256", bytes.slice());
  return Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function fromBase64(data: string) {
  let text: string;
  try {
    text = atob(data);
  } catch {
    throw invalid();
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
