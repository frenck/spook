import {
  FileSystemError,
  FileType,
  Uri,
  workspace,
  type WorkspaceFolder,
} from "vscode";

import { nodeName } from "./identity.ts";

const maxSize = 256_000;
const maxDepth = 8;
const batchSize = 4;

function eligible({ uri }: WorkspaceFolder) {
  return uri.scheme !== "spook" && !uri.query && !uri.fragment;
}

function allowed(name: string) {
  return (
    !!name &&
    !name.startsWith(".") &&
    !/^secrets\.ya?ml$/i.test(name) &&
    !/[\\/:\x00-\x1f]/.test(name)
  );
}

function check(current: () => boolean) {
  if (!workspace.isTrusted || !current()) throw Error("Stale firmware lookup");
}

async function readName(uri: Uri, current: () => boolean) {
  check(current);
  const stat = await workspace.fs.stat(uri);
  check(current);
  if (stat.type !== FileType.File) return;
  if (!(stat.size >= 0 && stat.size <= maxSize)) throw Error("Large firmware");
  const doc = workspace.textDocuments.find(
    (open) => !open.isClosed && open.uri.toString() === uri.toString(),
  );
  if (doc) {
    if (doc.offsetAt(doc.positionAt(maxSize + 1)) > maxSize)
      throw Error("Large firmware buffer");
    return nodeName(doc.getText());
  }
  const bytes = await workspace.fs.readFile(uri);
  check(current);
  if (bytes.length > maxSize) throw Error("Large firmware");
  return nodeName(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

type Result =
  { uri: Uri } | { problem: "missing" | "ambiguous" | "incomplete" };

export async function findFirmware(
  folders: readonly WorkspaceFolder[],
  name: string,
  current: () => boolean,
): Promise<Result> {
  // Share the limits across linked roots. A partial scan cannot prove uniqueness.
  let directories = 64;
  let entries = 4096;
  let files = 128;
  let match: Uri | undefined;
  try {
    for (const folder of folders) {
      if (!eligible(folder)) continue;
      const pending = [{ uri: Uri.joinPath(folder.uri, "esphome"), depth: 0 }];
      while (pending.length) {
        check(current);
        if (--directories < 0) return { problem: "incomplete" };
        const { uri, depth } = pending.pop()!;
        let stat;
        try {
          stat = await workspace.fs.stat(uri);
        } catch (error) {
          if (
            !depth &&
            error instanceof FileSystemError &&
            error.code === "FileNotFound"
          )
            continue;
          throw error;
        }
        if (stat.type !== FileType.Directory) continue;
        check(current);
        const children = await workspace.fs.readDirectory(uri);
        entries -= children.length;
        if (entries < 0) return { problem: "incomplete" };
        const candidates: Uri[] = [];
        for (const [part, type] of children) {
          if (!allowed(part)) continue;
          if (type === FileType.Directory) {
            if (depth >= maxDepth) return { problem: "incomplete" };
            pending.push({ uri: Uri.joinPath(uri, part), depth: depth + 1 });
          } else if (type === FileType.File && /\.ya?ml$/i.test(part)) {
            if (candidates.length === files) return { problem: "incomplete" };
            candidates.push(Uri.joinPath(uri, part));
          }
        }
        files -= candidates.length;
        // Overlap filesystem round trips without opening the whole folder at once.
        for (let i = 0; i < candidates.length; i += batchSize) {
          const batch = candidates.slice(i, i + batchSize);
          const names = await Promise.allSettled(
            batch.map((file) => readName(file, current)),
          );
          check(current);
          for (const [index, result] of names.entries()) {
            if (result.status === "rejected") return { problem: "incomplete" };
            if (result.value !== name) continue;
            const file = batch[index];
            if (match && match.toString() !== file.toString())
              return { problem: "ambiguous" };
            match = file;
          }
        }
      }
    }
    check(current);
    return match ? { uri: match } : { problem: "missing" };
  } catch {
    return { problem: "incomplete" };
  }
}

export async function firmwareName(folder: WorkspaceFolder, uri: Uri) {
  if (
    !eligible(folder) ||
    uri.scheme !== folder.uri.scheme ||
    uri.authority !== folder.uri.authority ||
    uri.query ||
    uri.fragment ||
    !/\.ya?ml$/i.test(uri.path)
  )
    return;
  let directory = Uri.joinPath(folder.uri, "esphome");
  if (!uri.path.startsWith(directory.path + "/")) return;
  const parts = uri.path.slice(directory.path.length + 1).split("/");
  if (parts.length > maxDepth + 1 || !parts.every(allowed)) return;
  try {
    for (const part of parts) {
      if (!workspace.isTrusted) return;
      if ((await workspace.fs.stat(directory)).type !== FileType.Directory)
        return;
      directory = Uri.joinPath(directory, part);
    }
    return await readName(directory, () => true);
  } catch {
    return;
  }
}
