import {
  FileType,
  Range,
  Uri,
  window,
  workspace,
  type WorkspaceFolder,
} from "vscode";
import { isMap, isScalar } from "yaml";

import { t } from "../../i18n.ts";
import type { YamlLocation } from "../diagnostics/locations.ts";
import { resolvePath } from "./paths.ts";
import { configurationYaml } from "./sections.ts";
import {
  type configurationProjects,
  folderOf,
  projectUri,
} from "./workspace.ts";

export async function openReportedLocation(
  projects: ReturnType<typeof configurationProjects>,
  linked: (folder: WorkspaceFolder) => boolean,
  { path, line, section }: YamlLocation,
  current: () => boolean,
  reported?: (path: string) => Uri | undefined,
): Promise<void> {
  if (!current()) return;
  if (!workspace.isTrusted) {
    void window.showInformationMessage(
      t("Opening a reported YAML location requires a trusted workspace."),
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
      t("The report does not identify a safe configuration file and line."),
    );
    return;
  }

  const folders = () =>
    (workspace.workspaceFolders ?? []).filter(
      (folder) => folder.uri.scheme !== "spook" && linked(folder),
    );
  const roots = folders();
  if (!roots.length) {
    const uri = reported?.(path);
    if (uri) {
      const valid = () => current() && workspace.isTrusted && !folders().length;
      try {
        const { type } = await workspace.fs.stat(uri);
        if (!valid()) return;
        if (type === FileType.File) return await show(uri, valid);
      } catch {
        if (!valid()) return;
      }
      void window.showInformationMessage(
        t(
          "Spook could not open this file on the home. Open its configuration folder, or link a folder of your own.",
        ),
      );
      return;
    }
    void window.showInformationMessage(
      t(
        "Link a configuration folder to this Home Assistant instance to open the reported file.",
      ),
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
      t(
        "Spook could not check every linked configuration folder. Try again after the folders finish loading.",
      ),
    );
    return;
  }
  if (!fresh()) return;
  const matches = roots.filter((_, i) => loaded[i]?.data.links.has(path));
  if (matches.length !== 1) {
    void window.showInformationMessage(
      matches.length
        ? t(
            "More than one linked configuration folder contains the reported file. Open it manually to choose the right copy.",
          )
        : t(
            "The reported file is not part of a linked Home Assistant configuration.",
          ),
    );
    return;
  }

  const [folder] = matches;
  const uri = projectUri(folder, path);
  const owns = () => folderOf(uri)?.uri.toString() === folder.uri.toString();
  const unavailable = () => {
    void window.showInformationMessage(
      t(
        "The reported file is no longer available as a regular YAML file in the linked folder.",
      ),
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
    await show(uri, () => fresh() && owns());
  } catch {
    if (fresh()) unavailable();
  }

  async function show(uri: Uri, fresh: () => boolean) {
    const doc =
      workspace.textDocuments.find(
        (doc) => !doc.isClosed && doc.uri.toString() === uri.toString(),
      ) ?? (await workspace.openTextDocument(uri));
    if (!fresh() || doc.isClosed || doc.uri.toString() !== uri.toString())
      return;
    if (line > doc.lineCount) {
      void window.showInformationMessage(
        t(
          "The reported line is outside the current file. Check the configuration again for an updated location.",
        ),
      );
      return;
    }
    if (section) {
      // Use the current buffer, including unsaved edits. A missing or
      // ambiguous key still opens the file at the top.
      const { contents } = configurationYaml(doc);
      if (isMap(contents)) {
        const matches = contents.items.filter(
          ({ key }) => isScalar(key) && key.value === section,
        );
        const key = matches.length === 1 && matches[0].key;
        if (isScalar(key) && key.range)
          line = doc.positionAt(key.range[0]).line + 1;
      }
    }
    await window.showTextDocument(doc, {
      selection: new Range(line - 1, 0, line - 1, 0),
    });
  }
}
