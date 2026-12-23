import { iconPage } from "./icon-page.ts";
import { tooOldMessage } from "../too-old.ts";
import { t } from "../../i18n.ts";
import {
  ColorThemeKind,
  commands,
  env,
  Range,
  Uri,
  window,
  type ExtensionContext,
  type WebviewView,
  type WebviewPanel,
  ViewColumn,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import { mapping } from "../../protocol/values.ts";
import type { ResolveSource } from "../completion/source.ts";
import type { HomeData } from "../home/home-data.ts";
import { gallery } from "./gallery.ts";
import { iconPosition } from "./icon-position.ts";

export function registerIconExplorer(
  context: ExtensionContext,
  resolve: ResolveSource,
) {
  let home: HomeData | undefined;
  let homeKey = "";
  let address: string | undefined;
  let sidebar: ReturnType<typeof mount> | undefined;
  let tab: ReturnType<typeof mount> | undefined;
  let panel: WebviewPanel | undefined;
  let focus = false;
  let initialFilters: { query: string; set: string } | undefined;
  function capture() {
    const editor = window.activeTextEditor;
    if (!editor || editor.selections.length !== 1) return;
    return {
      doc: editor.document,
      version: editor.document.version,
      selection: editor.selection,
      column: editor.viewColumn,
    };
  }
  let target: ReturnType<typeof capture>;

  function mount(view: WebviewView | WebviewPanel, expanded: boolean) {
    let browser: ReturnType<typeof gallery> | undefined;
    let generation = 0;
    let ready = false;
    let refresh = false;

    function stop() {
      generation++;
      browser?.dispose();
      browser = undefined;
    }

    function load() {
      stop();
      if (!view.visible || !ready) return;
      const webview = view.webview;
      const version = generation;
      function send(message: unknown) {
        if (version !== generation || !mapping(message)) return;
        if (message.type !== "reset") {
          void webview.postMessage(message);
          return;
        }
        void webview.postMessage({
          ...message,
          home: homeKey,
          filters: expanded ? initialFilters : undefined,
        });
        if (expanded) initialFilters = undefined;
      }
      if (!home?.iconCatalog) {
        send({
          type: "reset",
          generation,
          sets: [],
          message: home
            ? tooOldMessage("icons")
            : t("Connect to Home Assistant to browse icons."),
        });
        return;
      }
      const theme = window.activeColorTheme.kind;
      const dark =
        theme === ColorThemeKind.Dark || theme === ColorThemeKind.HighContrast;
      browser = gallery(home, dark, generation, send);
      const loading = browser.load(refresh);
      refresh = false;
      return loading;
    }

    async function insert(id: string, versionOfGallery: number) {
      const destination = expanded ? target : capture();
      if (
        !destination ||
        destination.doc.isClosed ||
        destination.version !== destination.doc.version
      ) {
        void window.showInformationMessage(
          expanded
            ? t(
                "Place the cursor in an icon value and run Open Icons in Editor again.",
              )
            : t(
                "Open a Home Assistant YAML file and place the cursor in an icon value.",
              ),
        );
        return;
      }
      const { doc, selection, version, column } = destination;
      const editor = window.activeTextEditor;
      const session = homeKey;
      const cursor = doc.offsetAt(selection.active);
      const source = await resolve(doc, cursor);
      if (
        versionOfGallery !== generation ||
        (expanded
          ? target !== destination || !panel?.active
          : !editor ||
            editor !== window.activeTextEditor ||
            !editor.selection.isEqual(selection)) ||
        doc.version !== version ||
        doc.isClosed
      )
        return;
      if (
        !source?.data?.iconCatalog ||
        source.data.iconCatalog !== home?.iconCatalog ||
        !source.current()
      ) {
        void window.showInformationMessage(
          t(
            "Open an item from Home or a configuration file linked to this home.",
          ),
        );
        return;
      }
      const span = iconPosition(doc.getText(), cursor);
      if (
        !span ||
        doc.offsetAt(selection.start) < span.start ||
        doc.offsetAt(selection.end) > span.end
      ) {
        void window.showInformationMessage(
          t("Place the cursor in a literal icon value first."),
        );
        return;
      }
      const range = new Range(
        doc.positionAt(span.start),
        doc.positionAt(span.end),
      );
      // Revealing the source can hide this webview and stop its gallery.
      // Keep checking the home and exact cursor location across that transition.
      const sourceEditor = expanded
        ? await window.showTextDocument(doc, {
            viewColumn: column,
            preview: false,
          })
        : editor;
      if (
        !sourceEditor ||
        sourceEditor !== window.activeTextEditor ||
        sourceEditor.document !== doc ||
        doc.isClosed ||
        doc.version !== version ||
        session !== homeKey ||
        !source.current() ||
        sourceEditor.selections.length !== 1 ||
        !sourceEditor.selection.isEqual(selection) ||
        (expanded && target !== destination)
      )
        return;
      if (!(await sourceEditor.edit((builder) => builder.replace(range, id))))
        void window.showWarningMessage(
          t(
            "The icon could not be inserted. Check that the editor is writable.",
          ),
        );
    }

    async function receive(message: unknown) {
      if (!mapping(message)) return;
      if (message.type === "ready") {
        ready = true;
        if (expanded || focus) {
          if (!expanded) focus = false;
          void view.webview.postMessage({ type: "focus" });
        }
        return load();
      }
      const version = generation;
      const action = await browser?.receive(message);
      if (!action || version !== generation || !view.visible) return;
      if (action.type === "insert") return insert(action.id, version);
      await env.clipboard.writeText(action.id);
      window.setStatusBarMessage(
        "$(check) " + t("Copied {0}", action.id),
        2500,
      );
    }

    const media = Uri.joinPath(context.extensionUri, "media");
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    const messages = view.webview.onDidReceiveMessage(receive);
    function changed() {
      if (!view.visible) {
        stop();
      } else if (ready && !browser) void load();
    }
    const visibility =
      "onDidChangeVisibility" in view
        ? view.onDidChangeVisibility(changed)
        : view.onDidChangeViewState(changed);
    const host = {
      filters: () => browser?.filters(),
      load,
      stop,
      refresh() {
        refresh = true;
        return load();
      },
      focus() {
        if (ready) return view.webview.postMessage({ type: "focus" });
      },
    };
    view.onDidDispose(() => {
      messages.dispose();
      visibility.dispose();
      stop();
      if (sidebar === host) sidebar = undefined;
      if (tab === host) {
        panel = tab = target = undefined;
      }
    });
    view.webview.html = iconPage(
      view.webview.cspSource,
      (file) => view.webview.asWebviewUri(Uri.joinPath(media, file)).toString(),
      expanded,
    );
    return host;
  }

  function reload() {
    return Promise.all([sidebar?.load(), tab?.load()]);
  }
  context.subscriptions.push(
    window.registerWebviewViewProvider("spook.icons", {
      resolveWebviewView(view) {
        sidebar = mount(view, false);
      },
    }),
    window.onDidChangeActiveColorTheme(() => void reload()),
    commands.registerCommand("spook.openIconBrowser", () => {
      if (!panel?.active) target = capture();
      if (panel) {
        panel.reveal();
        return tab?.focus();
      }
      initialFilters = sidebar?.filters();
      panel = window.createWebviewPanel(
        "spook.iconBrowser",
        t("Icons"),
        ViewColumn.Active,
      );
      tab = mount(panel, true);
    }),
    commands.registerCommand("spook.filterIcons", async () => {
      focus = true;
      await commands.executeCommand("spook.icons.focus");
      if (sidebar?.focus()) focus = false;
    }),
    commands.registerCommand("spook.refreshIcons", () => {
      const current = panel?.active ? tab : sidebar;
      const other = current === tab ? sidebar : tab;
      return Promise.all([current?.refresh(), other?.load()]);
    }),
    {
      dispose() {
        sidebar?.stop();
        panel?.dispose();
      },
    },
  );
  return {
    connect(remote?: Remote, data?: HomeData) {
      home = remote && data;
      // The same home that is back keeps its filters.
      if (!remote || remote.home !== address) {
        homeKey = crypto.randomUUID();
        target = undefined;
        initialFilters = undefined;
      }
      address = remote?.home;
      return reload();
    },
  };
}
