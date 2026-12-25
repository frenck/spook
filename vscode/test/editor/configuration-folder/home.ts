// A home with a configuration folder in memory. It answers the way
// writing/config_folder*.py does, so a test here is about the extension.
import { createHash } from "node:crypto";

import type { Remote } from "../../../src/connection/session.ts";

type Request = Record<string, any>;

export const sha = (data: string | Uint8Array) =>
  createHash("sha256").update(data).digest("hex");
export const bytes = (text: string) => new TextEncoder().encode(text);

const parent = (path: string) =>
  path.slice(0, Math.max(0, path.lastIndexOf("/")));
const last = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export const part = 512 * 1024;

export function fakeHome(
  start: Record<string, string> = { "configuration.yaml": "homeassistant:\n" },
  { home = "https://example.test/", name = "Canal House" } = {},
) {
  const files = new Map<string, { data: Buffer; version: number }>();
  const folders = new Set<string>([""]);
  const closed = new Map<string, string>();
  const links = new Set<string>();
  const uploads = new Map<
    string,
    { path: string; size: number; data: Buffer; replaces?: Buffer }
  >();
  // Deleted a moment ago, for when the file that replaces it does not arrive.
  const kept = new Map<string, Buffer>();
  const requests: { command: string; fields: Request }[] = [];
  let version = 0;
  let key = 0;

  function put(path: string, text: string | Uint8Array) {
    for (let up = parent(path); up; up = parent(up)) folders.add(up);
    files.set(path, { data: Buffer.from(text), version: ++version });
  }
  for (const [path, text] of Object.entries(start)) put(path, text);

  function taken(path: string) {
    const file = kept.get(path);
    kept.delete(path);
    return file;
  }
  function putBack(path: string, file: Buffer | undefined) {
    if (file && !files.has(path)) put(path, file);
  }
  // Whatever goes to a place gives back what was there when it is refused.
  function replacing(path: string, work: () => object) {
    const file = taken(path);
    const answer = work();
    if ("refused" in answer) putBack(path, file);
    return answer;
  }

  const marker = (path: string) => {
    const file = files.get(path)!;
    return sha(path).slice(0, 8) + "-" + file.version;
  };
  const closedAt = (path: string) => {
    for (let up = path; up; up = parent(up))
      if (closed.has(up)) return closed.get(up);
  };
  const no = (refused: string, why?: string) => ({
    refused,
    ...(why && { why }),
  });
  const there = (path: string) => files.has(path) || folders.has(path);
  const below = (path: string) =>
    [...files.keys(), ...folders].filter((file) => file.startsWith(path + "/"));

  function describe(path: string): Request {
    const file = files.get(path);
    const why = closedAt(path);
    const about = { name: last(path), folder: !file };
    if (why) return { ...about, size: 0, changed: 0, closed: why };
    return {
      ...about,
      size: file?.data.length ?? 0,
      changed: file ? 1_000 + file.version : 1_000,
      ...(file && { marker: marker(path) }),
      ...(links.has(path) && { link: true }),
    };
  }

  const inside = (path: string) =>
    [...files.keys(), ...folders].filter(
      (child) => child && parent(child) === path,
    );

  function list({ path, marker: known }: { path: string; marker?: string }) {
    const why = closedAt(path);
    if (why) return { path, ...no("closed", why) };
    if (!folders.has(path)) return { path, ...no("missing") };
    const entries = inside(path).sort().map(describe);
    const cut = entries.length > state.most;
    entries.splice(state.most);
    const now = sha(JSON.stringify(entries)).slice(0, 32);
    return {
      path,
      marker: now,
      ...(now !== known && { entries, ...(cut && { cut }) }),
    };
  }

  function unexpected(path: string, expected: Request) {
    const file = files.get(path);
    if (expected.nothing) return file ? no("exists") : undefined;
    if (!file) return no("gone");
    const same = expected.hash
      ? expected.hash === sha(file.data)
      : expected.marker === marker(path);
    return same ? undefined : no("changed");
  }

  function write(path: string, data: Buffer, expected: Request) {
    const refused = unexpected(path, expected);
    if (refused) return refused;
    put(path, data);
    const { changed, size } = describe(path);
    return { marker: marker(path), changed, size, hash: sha(data) };
  }

  const answers: Record<string, (fields: Request) => unknown> = {
    list({ folders: asked }) {
      let lookedAt = 0;
      return {
        folders: asked.map((folder: { path: string }) => {
          const { path } = folder;
          if (lookedAt >= state.most) return { path, ...no("busy") };
          lookedAt += Math.min(state.most, inside(path).length);
          return list(folder);
        }),
      };
    },
    look({ path, hash }) {
      if (!path)
        return { entry: { name: "", folder: true, size: 0, changed: 1 } };
      if (closedAt(parent(path))) return no("closed", closedAt(path));
      if (!there(path)) return no("missing");
      const file = files.get(path);
      return {
        entry: {
          ...describe(path),
          ...(hash && file && !closedAt(path) && { hash: sha(file.data) }),
        },
      };
    },
    read({ path, offset = 0, marker: known }) {
      if (closedAt(path)) return no("closed", closedAt(path));
      const file = files.get(path);
      if (!file) return no(folders.has(path) ? "not_a_file" : "missing");
      if (known && known !== marker(path)) return no("changed");
      return {
        marker: marker(path),
        size: file.data.length,
        data: file.data.subarray(offset, offset + part).toString("base64"),
      };
    },
    write: ({ path, data, expected }) =>
      closedAt(path)
        ? no("closed", closedAt(path))
        : replacing(path, () =>
            write(path, Buffer.from(data, "base64"), expected),
          ),
    upload({ step }) {
      if (step.restore) {
        putBack(step.restore, taken(step.restore));
        return { done: true };
      }
      if (step.start) {
        if (closedAt(step.start)) return no("closed", closedAt(step.start));
        uploads.set("upload-" + ++key, {
          path: step.start,
          size: step.size,
          data: Buffer.alloc(0),
          replaces: taken(step.start),
        });
        return { upload: "upload-" + key };
      }
      const id = step.add ?? step.finish ?? step.stop;
      const upload = uploads.get(id);
      if (!upload) return no("gone");
      if (step.add) {
        if (step.offset !== upload.data.length) return no("changed");
        upload.data = Buffer.concat([
          upload.data,
          Buffer.from(step.data, "base64"),
        ]);
        return {};
      }
      uploads.delete(id);
      if (!step.stop && upload.data.length === upload.size) {
        const answer = write(upload.path, upload.data, step.expected);
        if ("refused" in answer) putBack(upload.path, upload.replaces);
        return answer;
      }
      putBack(upload.path, upload.replaces);
      return step.stop ? {} : no("changed");
    },
    change({ path, change }) {
      if (closedAt(path)) return no("closed", closedAt(path));
      if (change.make) {
        if (there(path)) return no("exists");
        folders.add(path);
        return {};
      }
      if (!there(path)) return no("missing");
      if (below(path).some((file) => closed.has(file)))
        return no("holds_closed");
      if (change.delete) {
        const { folder, link, marker } = describe(path);
        const now = { folder, link, marker };
        const { delete: saw } = change;
        if (
          saw.folder !== now.folder ||
          saw.link !== now.link ||
          saw.marker !== now.marker
        )
          return no("changed");
        if (!change.recursive && below(path).length) return no("not_empty");
        if (files.has(path)) kept.set(path, files.get(path)!.data);
        for (const gone of [path, ...below(path)]) {
          files.delete(gone);
          folders.delete(gone);
        }
        return {};
      }
      const target = change.rename ?? change.copy;
      if (there(target)) return no("exists");
      for (const from of [path, ...below(path)]) {
        const to = target + from.slice(path.length);
        const file = files.get(from);
        if (file) put(to, file.data);
        else folders.add(to);
        if (!change.rename) continue;
        // The same file, so also the same time.
        if (file) files.set(to, file);
        files.delete(from);
        folders.delete(from);
      }
      return {};
    },
    search: () => ({ matches: [], cut: false, unread: 0 }),
  };

  const state = {
    // How many things of a folder it lists.
    most: 20_000,
    // Runs before the home answers. What it throws is what the client gets.
    before: undefined as
      ((command: string, fields: Request) => unknown) | undefined,
    // Runs after the home did it. Throwing here loses the answer.
    after: undefined as
      ((command: string, fields: Request) => unknown) | undefined,
  };

  const connect = () =>
    ({
      home,
      address: home,
      name,
      client: {
        result: { capabilities: ["editor.folder"] },
        async request(command: string, fields: Request) {
          const short = command.replace("spook/editor/folder_", "");
          requests.push({ command: short, fields });
          await state.before?.(short, fields);
          const answer = answers[short](fields);
          await state.after?.(short, fields);
          return answer;
        },
      },
    }) as unknown as Remote;

  return {
    home,
    state,
    files,
    folders,
    closed,
    links,
    uploads,
    kept,
    requests,
    answers,
    put,
    connect,
    text: (path: string) => files.get(path)?.data.toString(),
    sent: (command: string) =>
      requests.filter((request) => request.command === command),
  };
}
