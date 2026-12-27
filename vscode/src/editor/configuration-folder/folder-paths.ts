import {
  FileSystemError,
  type Tab,
  TabInputCustom,
  TabInputText,
  TabInputTextDiff,
  type TextDocument,
  Uri,
  window,
  workspace,
} from "vscode";

import { configurationScheme as scheme } from "../workspace/home-workspace.ts";
import { isBelow } from "./listings.ts";

// Which files and editors of VS Code are of one configuration folder.
export class FolderPaths {
  readonly root: Uri;

  constructor(root: Uri) {
    this.root = root;
  }

  owns(uri: Uri) {
    const { authority, path } = this.root;
    return (
      uri.scheme === scheme &&
      uri.authority.toLowerCase() === authority.toLowerCase() &&
      !uri.query &&
      !uri.fragment &&
      (uri.path === path || uri.path.startsWith(path + "/"))
    );
  }

  // The path the home knows. The folder itself has an empty one.
  relative(uri: Uri) {
    if (!this.owns(uri)) throw FileSystemError.FileNotFound(uri);
    return uri.path.slice(this.root.path.length + 1).replace(/\/$/, "");
  }

  uriOf(path: string) {
    return path ? Uri.joinPath(this.root, path) : this.root;
  }

  documents() {
    return workspace.textDocuments.filter(
      (doc) => !doc.isClosed && this.owns(doc.uri),
    );
  }

  openDocument(path: string): TextDocument | undefined {
    return this.documents().find((doc) => this.relative(doc.uri) === path);
  }

  // The unsaved text in a file, or in all files of a folder.
  unsavedBelow(path: string) {
    return this.documents().filter((doc) => {
      const file = this.relative(doc.uri);
      return doc.isDirty && (file === path || isBelow(file, path));
    });
  }

  // The other side of the comparisons VS Code itself shows of this file. One in
  // a tab behind another is not on the screen.
  comparedWith(path: string) {
    const originals = window.tabGroups.all.flatMap((group) =>
      group.tabs.flatMap(({ input, isActive }) =>
        isActive &&
        input instanceof TabInputTextDiff &&
        ["conflictResolution", "showModifications"].includes(
          input.original.scheme,
        ) &&
        this.owns(input.modified) &&
        this.relative(input.modified) === path
          ? [input.original.toString()]
          : [],
      ),
    );
    return workspace.textDocuments.filter(
      (doc) => !doc.isClosed && originals.includes(doc.uri.toString()),
    );
  }

  closeSavedTabs() {
    const tabs = window.tabGroups.all.flatMap((group) =>
      group.tabs.filter((tab) => !tab.isDirty && this.showsFile(tab)),
    );
    // A tab that stays open only shows what is not there any more.
    if (tabs.length)
      void window.tabGroups.close(tabs, true).then(undefined, () => undefined);
  }

  private showsFile({ input }: Tab) {
    // A picture or a video is a custom editor.
    if (input instanceof TabInputText || input instanceof TabInputCustom)
      return this.owns(input.uri);
    return (
      input instanceof TabInputTextDiff &&
      (this.owns(input.original) || this.owns(input.modified))
    );
  }
}
