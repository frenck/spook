import {
  type Disposable,
  type ExtensionContext,
  type TextDocument,
  type TextEditor,
  type Uri,
  ViewColumn,
  type WebviewPanel,
  window,
  workspace,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { momentText, t } from "../../i18n.ts";
import { ghostFolder } from "../../pages/ghost.ts";
import { messageOf } from "../../protocol/values.ts";
import type { CompletionSource, ResolveSource } from "../completion/source.ts";
import { outlineStates } from "../outline/states.ts";
import type { States } from "../outline/view.ts";
import { previewModel, ViewLimitError } from "./preview-model.ts";
import { previewPage } from "./preview-page.ts";

type Model = ReturnType<typeof previewModel>;

// Why this shows the sketch and not the dashboard that Home Assistant
// draws. With a browser, a button opens that one there.
export type SketchReason = { text: string; browser?: () => void };

function reason(error: unknown) {
  return messageOf(error, t("Could not preview this dashboard."));
}

// One tab with a sketch, for as long as it is open.
class SketchPanel {
  private readonly current: () => Remote | undefined;
  private readonly resolve: ResolveSource;
  private readonly uri: Uri;
  private readonly offset: number;
  private readonly panel: WebviewPanel;
  private readonly feed: ReturnType<typeof outlineStates>;
  private doc: TextDocument;
  private isDisposed = false;
  // The view that was chosen. Its name finds it back when views move.
  private chosen: { index: number; name?: string } | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private version = 0;
  private ids: string[] = [];
  // The last text with a layout, to fall back on during a typo.
  private worked: string | undefined;
  private note = "";
  // The last states of a home, and the moment they were known to be right.
  private earlier: { home: string; states: States; at: number } | undefined;
  private connection: Remote | undefined;
  private home: string | undefined;

  constructor(
    editor: TextEditor,
    current: () => Remote | undefined,
    resolve: ResolveSource,
    onClosed: (closed: SketchPanel) => void,
    why?: SketchReason,
  ) {
    this.current = current;
    this.resolve = resolve;
    this.doc = editor.document;
    this.uri = this.doc.uri;
    this.offset = this.doc.offsetAt(editor.selection.active);
    this.panel = window.createWebviewPanel(
      "spook.dashboardPreview",
      t("Dashboard preview"),
      { viewColumn: ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, localResourceRoots: ghostFolder() },
    );
    this.feed = outlineStates(current, () => this.send());
    this.connection = current();
    this.home = this.connection?.home;

    const listeners = this.listen(why);
    this.panel.onDidDispose(() => {
      this.isDisposed = true;
      this.version++;
      clearTimeout(this.timer);
      this.feed.stop();
      for (const listener of listeners) listener.dispose();
      onClosed(this);
    });
    this.panel.webview.html = previewPage(this.panel.webview, why);
  }

  dispose() {
    this.panel.dispose();
  }

  changeHome(home?: string) {
    const connection = this.current();
    if (this.isDisposed) return;
    if (this.connection === connection && this.home === home) return;
    const previous = this.home;
    this.stopFeed(previous);
    this.connection = connection;
    this.home = home;

    // A dropped connection leaves the states of before, with their time.
    // After signing out or in another home nothing of this one stays.
    if (previous && previous !== home) {
      this.earlier = undefined;
      if (this.uri.scheme.startsWith("spook")) return this.dispose();
    }
    if (this.panel.visible) void this.update();
  }

  private listen(why?: SketchReason): Disposable[] {
    const panel = this.panel;
    const sameFile = (other: TextDocument) =>
      other.uri.toString() === this.uri.toString();
    let visible = panel.visible;
    return [
      workspace.onDidChangeTextDocument((event) => {
        if (
          sameFile(event.document) &&
          panel.visible &&
          event.contentChanges.length
        )
          this.updateSoon();
      }),
      // Changing the language of a file closes and opens it as well.
      workspace.onDidOpenTextDocument((opened) => {
        if (!sameFile(opened)) return;
        this.doc = opened;
        if (panel.visible) this.updateSoon();
      }),
      workspace.onDidCloseTextDocument((closed) => {
        if (sameFile(closed) && panel.visible) this.updateSoon();
      }),
      panel.onDidChangeViewState(() => {
        if (visible === panel.visible) return;
        visible = panel.visible;
        if (visible) void this.update();
        else this.pause();
      }),
      panel.webview.onDidReceiveMessage((message: unknown) => {
        if (message === "ready") void this.update();
        else if (message === "browser") why?.browser?.();
        else if (
          typeof message === "number" &&
          Number.isSafeInteger(message) &&
          message >= 0
        ) {
          this.chosen = { index: message };
          void this.update();
        }
      }),
    ];
  }

  private send(model?: Model) {
    const remote = this.current();
    const live = remote && this.feed.states;
    const earlier = this.earlier;
    const states = live || earlier?.states;
    const values = this.ids.flatMap((id) => {
      const entry = states?.get(id);
      if (!entry) return [];
      const value = [entry.state, entry.unit].filter(Boolean).join(" ");
      return [[id, { name: entry.name, value }]];
    });
    const status = [];
    if (this.note) status.push(t("Last layout that worked"));
    if (values.length && live)
      status.push(
        t("Current states · {0} of {1}", values.length, this.ids.length),
      );
    else if (values.length && earlier) {
      if (!remote) status.push(t("Disconnected"));
      status.push(t("States from {0}", momentText(earlier.at)));
    }
    void this.panel.webview.postMessage({
      model,
      values,
      note: this.note,
      status: status.join(" · ") || t("Draft preview"),
    });
  }

  // Without a feed the states on screen get older. Remember from when.
  private stopFeed(home = this.current()?.home) {
    const { states } = this.feed;
    if (states && home) this.earlier = { home, states, at: Date.now() };
    this.feed.stop();
  }

  private pause() {
    this.version++;
    clearTimeout(this.timer);
    this.stopFeed();
  }

  private updateSoon() {
    this.version++;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.update(), 250);
  }

  private layout(text: string) {
    const chosen = this.chosen;
    const model = previewModel(text, this.offset, chosen?.index, chosen?.name);
    const name = model.tabs[model.index];
    // A view can be missing halfway through an edit. Wait for it.
    if (!chosen || chosen.index === model.index || chosen.name === name)
      this.chosen = { index: model.index, name };
    return model;
  }

  private async update() {
    clearTimeout(this.timer);
    const request = ++this.version;
    const valid = () =>
      request === this.version && !this.isDisposed && this.panel.visible;
    if (!valid()) return;

    let source: CompletionSource | undefined;
    try {
      let model: Model;
      try {
        if (this.doc.isClosed) throw Error(t("The file is closed."));
        source = await this.resolve(this.doc, 0);
        if (!valid()) return;
        if (source?.kind !== "dashboard" || !source.current())
          throw Error(
            t(
              "Open a dashboard draft or a recognized YAML dashboard to preview it.",
            ),
          );
        model = this.layout(source.text);
        this.worked = source.text;
        this.note = "";
      } catch (error) {
        if (!valid()) return;
        if (this.worked === undefined) throw error;
        model = this.layout(this.worked);
        this.note = reason(error);
      }

      const known = new Set(this.ids);
      if (
        !source?.data ||
        model.ids.length !== known.size ||
        model.ids.some((id) => !known.has(id))
      )
        this.stopFeed();
      this.ids = model.ids;
      this.send(model);
      if (!source) return;

      // Limit the subscription to known IDs even for unsaved managed drafts.
      const linked = { ...source, documentEntities: () => [] };
      await this.feed.follow(linked, workspace.isTrusted ? this.ids : []);
      if (valid() && this.feed.states) this.send();
    } catch (error) {
      if (!valid()) return;
      this.stopFeed();
      this.ids = [];
      void this.panel.webview.postMessage({
        navigation:
          error instanceof ViewLimitError ? error.navigation : undefined,
        error: reason(error),
      });
    }
  }
}

// A sketch of the dashboard that needs nothing of Home Assistant.
export function dashboardSketch(
  context: ExtensionContext,
  current: () => Remote | undefined,
  resolve: ResolveSource,
) {
  let open: SketchPanel | undefined;
  const clear = () => open?.dispose();
  // It holds the document and the connection of the home.
  const closed = (panel: SketchPanel) => {
    if (open === panel) open = undefined;
  };
  context.subscriptions.push({ dispose: clear });
  return {
    show(editor: TextEditor, why?: SketchReason) {
      clear();
      open = new SketchPanel(editor, current, resolve, closed, why);
    },
    clear,
    changeHome: (home?: string) => open?.changeHome(home),
  };
}
