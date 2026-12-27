import { type TextDocument, window, workspace } from "vscode";

import { setContext } from "../../context-key.ts";

// What the menus of VS Code know about the YAML file in the active editor.
export class FileContext {
  private file = false;
  private dashboard = false;
  private linked = false;
  private topics = "";
  private topicsAtCursor?: () => string;

  setFile(value: boolean) {
    if (this.file === value) return;
    this.file = value;
    void setContext("spook.configurationFile", value);
  }

  setDashboard(value: boolean) {
    if (this.dashboard === value) return;
    this.dashboard = value;
    void setContext("spook.fileDashboard", value);
  }

  setLinked(value: boolean, flows = false) {
    void setContext("spook.linkedFlows", value && flows);
    if (this.linked === value) return;
    this.linked = value;
    void setContext("spook.linkedEditor", value);
  }

  // The topics follow the cursor, until the text changes.
  followTopics(doc: TextDocument, topicsAt: (offset: number) => string) {
    const { version } = doc;
    this.topicsAtCursor = () => {
      const active = window.activeTextEditor;
      if (
        !workspace.isTrusted ||
        active?.document !== doc ||
        doc.version !== version ||
        doc.isClosed
      )
        return "";
      return topicsAt(
        active.selection ? doc.offsetAt(active.selection.active) : 0,
      );
    };
    this.updateTopics();
  }

  updateTopics() {
    const topics = this.topicsAtCursor?.() ?? "";
    if (this.topics === topics) return;
    this.topics = topics;
    void setContext("spook.fileTopics", topics);
  }

  clearTopics() {
    this.topicsAtCursor = undefined;
    this.updateTopics();
  }

  clear() {
    this.setLinked(false);
    this.setDashboard(false);
    this.setFile(false);
    this.clearTopics();
  }

  isFile() {
    return this.file;
  }

  isDashboard() {
    return this.dashboard;
  }

  activeTopics() {
    return this.topics;
  }
}
