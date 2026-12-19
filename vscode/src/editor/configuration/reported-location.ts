import {
  FileType,
  Range,
  Uri,
  window,
  workspace,
  type WorkspaceFolder,
} from "vscode";
import { resolvePath } from "./paths.ts";
import {
  folderOf,
  projectUri,
  type configurationProjects,
} from "./workspace.ts";

export async function openReportedLocation(
  projects: ReturnType<typeof configurationProjects>,
  linked: (folder: WorkspaceFolder) => boolean,
  { path, line }: { path: string; line: number },
  current: () => boolean,
): Promise<void> {
  if (!current()) return;
  if (!workspace.isTrusted) {
    void window.showInformationMessage(
      "Opening a reported YAML location requires a trusted workspace.",
    );
    return;
  }
  if (
    !Number.isSafeInteger(line) ||
    line < 1 ||
    typeof path !== "string" ||
    !/\.ya?ml$/i.test(path) ||
    /[%?#]/.test(path) ||
    resolvePath("", path) !== path
  ) {
    void window.showInformationMessage(
      "The report does not identify a safe configuration file and line.",
    );
    return;
  }

  const folders = () =>
    (workspace.workspaceFolders ?? []).filter(
      (folder) => folder.uri.scheme !== "spook" && linked(folder),
    );
  const roots = folders();
  if (!roots.length) {
    void window.showInformationMessage(
      "Link a configuration folder to this Home Assistant instance to open the reported file.",
    );
    return;
  }

  const loaded = await Promise.all(
    roots.map((root) => projects.forFolder(root)),
  );
  function fresh() {
    if (!current() || !workspace.isTrusted) return false;
    const active = folders();
    return (
      active.length === roots.length &&
      roots.every(
        (root, i) =>
          active[i].uri.toString() === root.uri.toString() &&
          loaded[i]?.current(),
      )
    );
  }
  if (!current() || !workspace.isTrusted) return;
  if (loaded.some((project) => !project || project.data.limited)) {
    void window.showInformationMessage(
      "Spook could not check every linked configuration folder. Try again after the folders finish loading.",
    );
    return;
  }
  if (!fresh()) return;
  const matches = roots.filter((_, i) => loaded[i]?.data.links.has(path));
  if (matches.length !== 1) {
    void window.showInformationMessage(
      matches.length
        ? "More than one linked configuration folder contains the reported file. Open it manually to choose the right copy."
        : "The reported file is not part of a linked Home Assistant configuration.",
    );
    return;
  }

  const [folder] = matches;
  const uri = projectUri(folder, path);
  const owns = () => folderOf(uri)?.uri.toString() === folder.uri.toString();
  const unavailable = () => {
    void window.showInformationMessage(
      "The reported file is no longer available as a regular YAML file in the linked folder.",
    );
  };
  if (!owns()) return unavailable();
  try {
    // A cached include can have been replaced by a symlink since the scan.
    let target = folder.uri;
    for (const part of path.split("/")) {
      const { type } = await workspace.fs.stat(target);
      if (!fresh()) return;
      if (type !== FileType.Directory) return unavailable();
      target = Uri.joinPath(target, part);
    }
    const { type } = await workspace.fs.stat(uri);
    if (!fresh()) return;
    if (type !== FileType.File || !owns()) return unavailable();
    const doc =
      workspace.textDocuments.find(
        (doc) => !doc.isClosed && doc.uri.toString() === uri.toString(),
      ) ?? (await workspace.openTextDocument(uri));
    if (
      !fresh() ||
      !owns() ||
      doc.isClosed ||
      doc.uri.toString() !== uri.toString()
    )
      return;
    if (line > doc.lineCount) {
      void window.showInformationMessage(
        "The reported line is outside the current file. Check the configuration again for an updated location.",
      );
      return;
    }
    await window.showTextDocument(doc, {
      selection: new Range(line - 1, 0, line - 1, 0),
    });
  } catch {
    if (fresh()) unavailable();
  }
}
