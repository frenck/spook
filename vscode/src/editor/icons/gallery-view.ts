import { env, Uri, type WebviewPanel, type WebviewView, window } from "vscode";

import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import type { ResolveSource } from "../completion/source.ts";
import type { HomeData } from "../home/home-data.ts";
import { isDark } from "./dark-theme.ts";
import { gallery } from "./gallery.ts";
import { iconPage } from "./icon-page.ts";
import { type Cursor, cursorNow, insertIcon } from "./insert-icon.ts";

// What the side bar and the tab with icons share.
export type IconExplorer = {
  resolve: ResolveSource;
  media: Uri;
  home?: HomeData;
  // Another one for every other home.
  homeKey: string;
  // Where an icon of the tab goes. The side bar uses the cursor of that moment.
  target?: Cursor;
  // The filters of the side bar, for the tab to start with.
  filters?: { query: string; set: string };
  // The side bar gets the focus as soon as its page is there.
  focus: boolean;
};

// One page with icons: the side bar or the tab.
export class GalleryView {
  private readonly view: WebviewView | WebviewPanel;
  private readonly explorer: IconExplorer;
  private readonly isTab: boolean;
  private browser: ReturnType<typeof gallery> | undefined;
  private generation = 0;
  private ready = false;
  private mustRefresh = false;

  constructor(
    view: WebviewView | WebviewPanel,
    explorer: IconExplorer,
    closed: (view: GalleryView) => void,
  ) {
    this.view = view;
    this.explorer = explorer;
    this.isTab = "active" in view;
    const { webview } = view;
    const { media } = explorer;
    webview.options = { enableScripts: true, localResourceRoots: [media] };
    const messages = webview.onDidReceiveMessage((message) =>
      this.receive(message),
    );
    const changed = () => {
      if (!view.visible) this.stop();
      else if (this.ready && !this.browser) void this.load();
    };
    const visibility =
      "onDidChangeVisibility" in view
        ? view.onDidChangeVisibility(changed)
        : view.onDidChangeViewState(changed);
    view.onDidDispose(() => {
      messages.dispose();
      visibility.dispose();
      this.stop();
      closed(this);
    });
    webview.html = iconPage(
      webview.asWebviewUri(Uri.joinPath(media, "icons.js")).toString(),
      this.isTab,
      webview,
    );
  }

  get filters() {
    return this.browser?.filters();
  }

  focus() {
    if (this.ready) return this.view.webview.postMessage({ type: "focus" });
  }

  stop() {
    this.generation++;
    this.browser?.dispose();
    this.browser = undefined;
  }

  refresh() {
    this.mustRefresh = true;
    return this.load();
  }

  load() {
    this.stop();
    if (!this.view.visible || !this.ready) return;
    const { home } = this.explorer;
    const generation = this.generation;
    const send = (message: unknown) => this.send(message, generation);
    if (!home) {
      send({
        type: "reset",
        generation,
        sets: [],
        message: t("Connect to Home Assistant to browse icons."),
      });
      return;
    }
    this.browser = gallery(home, isDark(), generation, send);
    const loading = this.browser.load(this.mustRefresh);
    this.mustRefresh = false;
    return loading;
  }

  private send(message: unknown, generation: number) {
    if (generation !== this.generation || !mapping(message)) return;
    const { webview } = this.view;
    if (message.type !== "reset") {
      void webview.postMessage(message);
      return;
    }
    const { homeKey, filters } = this.explorer;
    void webview.postMessage({
      ...message,
      home: homeKey,
      filters: this.isTab ? filters : undefined,
    });
    if (this.isTab) this.explorer.filters = undefined;
  }

  private async receive(message: unknown) {
    if (!mapping(message)) return;
    if (message.type === "ready") {
      this.ready = true;
      if (this.isTab || this.explorer.focus) {
        if (!this.isTab) this.explorer.focus = false;
        void this.focus();
      }
      return this.load();
    }
    const generation = this.generation;
    const action = await this.browser?.receive(message);
    if (!action || generation !== this.generation || !this.view.visible) return;
    if (action.type === "insert") return this.insert(action.id);
    await env.clipboard.writeText(action.id);
    window.setStatusBarMessage("$(check) " + t("Copied {0}", action.id), 2500);
  }

  private async insert(id: string) {
    const explorer = this.explorer;
    const cursor = this.isTab ? explorer.target : cursorNow();
    if (
      !cursor ||
      cursor.doc.isClosed ||
      cursor.version !== cursor.doc.version
    ) {
      void window.showInformationMessage(
        this.isTab
          ? t(
              "Place the cursor in an icon value and run Open Icons in Editor again.",
            )
          : t(
              "Open a Home Assistant YAML file and place the cursor in an icon value.",
            ),
      );
      return;
    }
    const view = this.view;
    const generation = this.generation;
    const { homeKey } = explorer;
    const sameTarget = () => !this.isTab || explorer.target === cursor;
    await insertIcon(id, cursor, {
      fromTab: this.isTab,
      resolve: explorer.resolve,
      home: () => explorer.home,
      wanted: () =>
        generation === this.generation &&
        sameTarget() &&
        (!("active" in view) || view.active),
      sameHome: () => explorer.homeKey === homeKey && sameTarget(),
    });
  }
}
