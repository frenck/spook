import { t } from "../../i18n.ts";
import {
  commands,
  ViewColumn,
  window,
  workspace,
  type ExtensionContext,
  type WebviewPanel,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import type { ResolveSource } from "../completion/source.ts";
import { outlineStates } from "../outline/states.ts";
import type { States } from "../outline/view.ts";
import { previewModel, ViewLimitError } from "./preview-model.ts";
import { previewPage } from "./preview-page.ts";

export function registerDashboardPreview(
  context: ExtensionContext,
  current: () => Remote | undefined,
  resolve: ResolveSource,
) {
  let open: WebviewPanel | undefined;
  const clear = () => open?.dispose();
  context.subscriptions.push(
    { dispose: clear },
    commands.registerCommand("spook.previewDashboard", () => {
      const editor = window.activeTextEditor;
      if (!editor) return;
      const doc = editor.document;
      const offset = doc.offsetAt(editor.selection.active);
      clear();
      const panel = window.createWebviewPanel(
        "spook.dashboardPreview",
        t("Dashboard preview"),
        { viewColumn: ViewColumn.Beside, preserveFocus: true },
        { enableScripts: true, localResourceRoots: [] },
      );
      open = panel;
      let selected: number | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let version = 0;
      let ids: string[] = [];
      const send = (
        states: States,
        model?: ReturnType<typeof previewModel>,
      ) => {
        const values = ids.flatMap((id) => {
          const entry = states?.get(id);
          return entry
            ? [
                [
                  id,
                  {
                    name: entry.name,
                    value: [entry.state, entry.unit].filter(Boolean).join(" "),
                  },
                ],
              ]
            : [];
        });
        void panel.webview.postMessage({
          model,
          values,
          status: values.length
            ? t("Current states · {0} of {1}", values.length, ids.length)
            : t("Draft preview"),
        });
      };
      const feed = outlineStates(current, (_, states) => send(states));
      function stop() {
        version++;
        clearTimeout(timer);
        feed.stop();
      }
      async function update() {
        clearTimeout(timer);
        const request = ++version;
        const valid = () =>
          request === version &&
          open === panel &&
          panel.visible &&
          !doc.isClosed;
        if (!valid()) return;
        try {
          const source = await resolve(doc, 0);
          if (!valid()) return;
          if (source?.kind !== "dashboard" || !source.current())
            throw Error(
              t(
                "Open a dashboard draft or a recognized YAML dashboard to preview it.",
              ),
            );
          const model = previewModel(source.text, offset, selected);
          ids = model.ids;
          selected = model.index;
          // Limit the subscription to known IDs even for unsaved managed drafts.
          const linked = { ...source, documentEntities: () => [] };
          send(undefined, model);
          await feed.follow(linked, workspace.isTrusted ? ids : []);
          if (valid() && feed.states) send(feed.states);
        } catch (error) {
          if (!valid()) return;
          feed.stop();
          ids = [];
          const navigation =
            error instanceof ViewLimitError ? error.navigation : undefined;
          if (navigation) selected = navigation.index;
          void panel.webview.postMessage({
            navigation,
            error:
              error instanceof Error
                ? error.message
                : t("Could not preview this dashboard."),
          });
        }
      }
      let visible = panel.visible;
      const subscriptions = [
        workspace.onDidChangeTextDocument((event) => {
          if (
            event.document !== doc ||
            !panel.visible ||
            !event.contentChanges.length
          )
            return;
          version++;
          clearTimeout(timer);
          timer = setTimeout(() => void update(), 250);
        }),
        workspace.onDidCloseTextDocument((closed) => {
          if (closed === doc) panel.dispose();
        }),
        panel.onDidChangeViewState(() => {
          if (visible === panel.visible) return;
          visible = panel.visible;
          if (!visible) stop();
          else void update();
        }),
        panel.webview.onDidReceiveMessage((message: unknown) => {
          if (message === "ready") void update();
          else if (
            typeof message === "number" &&
            Number.isSafeInteger(message) &&
            message >= 0
          ) {
            selected = message;
            void update();
          }
        }),
      ];
      panel.onDidDispose(() => {
        if (open === panel) open = undefined;
        stop();
        for (const listener of subscriptions) listener.dispose();
      });
      panel.webview.html = previewPage();
    }),
  );
  return clear;
}
