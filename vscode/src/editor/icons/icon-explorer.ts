import {
  ColorThemeKind,
  commands,
  env,
  Range,
  Uri,
  window,
  type ExtensionContext,
  type Webview,
  type WebviewView,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import { mapping } from "../../protocol/values.ts";
import type { ResolveSource } from "../completion/source.ts";
import type { HomeData } from "../home/home-data.ts";
import { gallery } from "./gallery.ts";
import { iconPosition } from "./icon-position.ts";

function page(webview: Webview, media: Uri) {
  const resource = (file: string) =>
    webview.asWebviewUri(Uri.joinPath(media, file));
  const nonce = crypto.randomUUID();
  return `<!doctype html>
<html lang="en"><head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src ${webview.cspSource}; img-src data:;">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Home Assistant icons</title>
<link rel="stylesheet" href="${resource("icons.css")}">
</head><body>
<main id="app"></main>
<script nonce="${nonce}" src="${resource("icons.js")}"></script>
</body></html>`;
}

export function registerIconExplorer(
  context: ExtensionContext,
  resolve: ResolveSource,
) {
  let view: WebviewView | undefined;
  let home: HomeData | undefined;
  let browser: ReturnType<typeof gallery> | undefined;
  let generation = 0;
  let homeKey = "";
  let ready = false;
  let focus = false;
  let refresh = false;

  function stop() {
    generation++;
    browser?.dispose();
    browser = undefined;
  }

  function load() {
    stop();
    if (!view?.visible || !ready) return;
    const target = view.webview;
    const version = generation;
    function send(message: unknown) {
      if (version !== generation || !mapping(message)) return;
      void target.postMessage(
        message.type === "reset" ? { ...message, home: homeKey } : message,
      );
    }
    if (!home?.iconCatalog) {
      send({
        type: "reset",
        generation,
        sets: [],
        message: home
          ? "Update Spook and reconnect to browse icons."
          : "Connect to Home Assistant to browse icons.",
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
    const editor = window.activeTextEditor;
    const doc = editor?.document;
    if (!editor || !doc || editor.selections.length !== 1) {
      void window.showInformationMessage(
        "Open a Home Assistant YAML file and place the cursor in an icon value.",
      );
      return;
    }
    const version = doc.version;
    const selection = editor.selection;
    const cursor = doc.offsetAt(selection.active);
    const source = await resolve(doc, cursor);
    if (
      versionOfGallery !== generation ||
      editor !== window.activeTextEditor ||
      !editor.selection.isEqual(selection) ||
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
        "Open a managed document or a configuration file linked to this home.",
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
        "Place the cursor in a literal icon value first.",
      );
      return;
    }
    const range = new Range(
      doc.positionAt(span.start),
      doc.positionAt(span.end),
    );
    if (!(await editor.edit((builder) => builder.replace(range, id))))
      void window.showWarningMessage(
        "The icon could not be inserted. Check that the editor is writable.",
      );
  }

  async function receive(message: unknown) {
    if (!mapping(message)) return;
    if (message.type === "ready") {
      ready = true;
      if (focus) {
        focus = false;
        void view?.webview.postMessage({ type: "focus" });
      }
      return load();
    }
    const version = generation;
    const action = await browser?.receive(message);
    if (!action || version !== generation || !view?.visible) return;
    if (action.type === "insert") return insert(action.id, version);
    await env.clipboard.writeText(action.id);
    window.setStatusBarMessage("$(check) Copied " + action.id, 2500);
  }

  context.subscriptions.push(
    window.registerWebviewViewProvider("spook.icons", {
      resolveWebviewView(panel) {
        view = panel;
        ready = false;
        const media = Uri.joinPath(context.extensionUri, "media");
        panel.webview.options = {
          enableScripts: true,
          localResourceRoots: [media],
        };
        const messages = panel.webview.onDidReceiveMessage((message) => {
          if (panel === view) return receive(message);
        });
        const visibility = panel.onDidChangeVisibility(() => {
          if (panel !== view) return;
          if (!panel.visible) stop();
          else if (ready && !browser) void load();
        });
        panel.onDidDispose(() => {
          messages.dispose();
          visibility.dispose();
          if (view === panel) {
            view = undefined;
            ready = false;
            stop();
          }
        });
        panel.webview.html = page(panel.webview, media);
      },
    }),
    window.onDidChangeActiveColorTheme(() => void load()),
    commands.registerCommand("spook.showIcons", () =>
      commands.executeCommand("spook.icons.focus"),
    ),
    commands.registerCommand("spook.filterIcons", async () => {
      focus = !ready;
      await commands.executeCommand("spook.icons.focus");
      if (ready) await view?.webview.postMessage({ type: "focus" });
    }),
    commands.registerCommand("spook.refreshIcons", () => {
      refresh = true;
      return load();
    }),
    { dispose: stop },
  );
  return {
    connect(remote?: Remote, data?: HomeData) {
      home = remote && data;
      homeKey = crypto.randomUUID();
      refresh = false;
      return load();
    },
  };
}
