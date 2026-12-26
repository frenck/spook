import type { WorkspaceFolder } from "vscode";

import { Uri } from "../../vscode.ts";

// A configuration folder is an object here, with the text of every path in it.
type Files = Record<string, string | undefined>;

// What is directly in one folder. It stays a folder when a path like it comes
// later.
export function listing(files: Files, folder: string) {
  const prefix = folder ? folder + "/" : "";
  const names = new Map<string, boolean>();
  for (const path of Object.keys(files)) {
    if (!path.startsWith(prefix)) continue;
    const [name, child] = path.slice(prefix.length).split("/");
    names.set(name, child !== undefined || !!names.get(name));
  }

  return [...names].map(([name, directory]) => ({ name, directory }));
}

// What `project()` reads from. It sees a file that changes or comes later too.
// A path without a text is a file that cannot be read. `reads` gets the path of
// each file that is asked for.
export function inMemory(files: Files, reads: string[] = []) {
  return {
    async read(path: string) {
      reads.push(path);
      const text = files[path];
      if (text === undefined) throw new Error("Unreadable");

      return text;
    },
    list: async (folder: string) => listing(files, folder),
  };
}

export function workspaceFolder(name: string, scheme = "file", query = "") {
  const uri = Uri.from({ scheme, path: "/" + name, query });
  return { name, uri } as unknown as WorkspaceFolder;
}
