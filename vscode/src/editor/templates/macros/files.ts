import {
  FileSystemError,
  FileType,
  Uri,
  workspace,
  type WorkspaceFolder,
} from "vscode";
import { t } from "../../../i18n.ts";

type MacroFile = { path: string; text: string };

const most = 128;
const longest = 1_000_000;

export const macroFolder = "custom_templates";

// Where a file with macros is for a template that imports it.
export function macroPath(folder: WorkspaceFolder, uri: Uri) {
  const root = Uri.joinPath(folder.uri, macroFolder).path + "/";
  if (uri.path.startsWith(root) && uri.path.endsWith(".jinja"))
    return uri.path.slice(root.length);
}

function openText(uri: Uri) {
  return workspace.textDocuments
    .find((doc) => !doc.isClosed && doc.uri.toString() === uri.toString())
    ?.getText();
}

async function list(uri: Uri, prefix: string, found: string[]) {
  const entries = await workspace.fs.readDirectory(uri);
  for (const [name, type] of entries.sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (found.length > most) return;
    if (name.startsWith(".")) continue;
    // A symbolic link has another type, and can lead out of the folder.
    if (type === FileType.Directory)
      await list(Uri.joinPath(uri, name), prefix + name + "/", found);
    else if (type === FileType.File && name.endsWith(".jinja"))
      found.push(prefix + name);
  }
}

// The macros of a folder, with what is on the screen for the open ones. An
// unchanged text gives the same object, so nobody reads through it twice.
export function macroFiles() {
  const folders = new Map<
    string,
    Promise<{ files: MacroFile[]; complete: boolean }>
  >();
  const latest = new Map<string, MacroFile>();

  async function read(folder: WorkspaceFolder) {
    const root = Uri.joinPath(folder.uri, macroFolder);
    const paths: string[] = [];
    try {
      await list(root, "", paths);
    } catch (error) {
      // Most homes have no macros. That is not the same as not being able to
      // read them.
      const none =
        error instanceof FileSystemError && error.code === "FileNotFound";
      return { files: [], complete: none };
    }

    const files: MacroFile[] = [];
    let complete = paths.length <= most;
    for (const path of paths.slice(0, most)) {
      try {
        const bytes = await workspace.fs.readFile(Uri.joinPath(root, path));
        if (bytes.byteLength > longest) throw new Error("too large");
        files.push({ path, text: new TextDecoder().decode(bytes) });
      } catch {
        complete = false;
      }
    }
    return { files, complete };
  }

  return {
    async get(folder: WorkspaceFolder) {
      const key = folder.uri.toString();
      let task = folders.get(key);
      if (!task) folders.set(key, (task = read(folder)));
      const { files, complete } = await task;
      return {
        files: files.map((file) => {
          const uri = Uri.joinPath(folder.uri, macroFolder, file.path);
          const text = openText(uri) ?? file.text;
          const known = latest.get(uri.toString());
          if (known?.text === text) return known;
          const next = { path: file.path, text };
          latest.set(uri.toString(), next);
          return next;
        }),
        ...(!complete && {
          gap: t("Spook could not read every file with macros."),
        }),
      };
    },
    forget() {
      folders.clear();
      latest.clear();
    },
  };
}
