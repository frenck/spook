import { momentText, t } from "../../i18n.ts";
import {
  commands,
  ViewColumn,
  window,
  workspace,
  type ExtensionContext,
  type TextDocument,
  type WebviewPanel,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import { ghostFolder } from "../../pages/ghost.ts";
import type { CompletionSource, ResolveSource } from "../completion/source.ts";
import { outlineStates } from "../outline/states.ts";
import type { States } from "../outline/view.ts";
import { previewModel, ViewLimitError } from "./preview-model.ts";
import { previewPage } from "./preview-page.ts";

type Model = ReturnType<typeof previewModel>;

export function registerDashboardPreview(
  context: ExtensionContext,
  current: () => Remote | undefined,
  resolve: ResolveSource,
) {
  let open: WebviewPanel | undefined;
  let changeHome: ((home?: string) => void) | undefined;
  const clear = () => open?.dispose();
  context.subscriptions.push(
    { dispose: clear },
    commands.registerCommand("spook.previewDashboard", () => {
      const editor = window.activeTextEditor;
      if (!editor) return;
      let doc: TextDocument = editor.document;
      const { uri } = doc;
      const offset = doc.offsetAt(editor.selection.active);
      clear();
      const panel = window.createWebviewPanel(
        "spook.dashboardPreview",
        t("Dashboard preview"),
        { viewColumn: ViewColumn.Beside, preserveFocus: true },
        { enableScripts: true, localResourceRoots: ghostFolder() },
      );
      open = panel;
      // The view somebody chose. Its name finds it back when views move.
      let chosen: { index: number; name?: string } | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let version = 0;
      let ids: string[] = [];
      // The last text with a layout, to fall back on during a typo.
      let worked: string | undefined;
      let note = "";
      // The last states of a home, and the moment they were known to be right.
      let earlier: { home: string; states: States; at: number } | undefined;

      const feed = outlineStates(current, () => send());

      function send(model?: Model) {
        const remote = current();
        const live = remote && feed.states;
        const states = live || earlier?.states;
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
        const status = [];
        if (note) status.push(t("Last layout that worked"));
        if (values.length && live)
          status.push(
            t("Current states · {0} of {1}", values.length, ids.length),
          );
        else if (values.length && earlier) {
          if (!remote) status.push(t("Disconnected"));
          status.push(t("States from {0}", momentText(earlier.at)));
        }
        void panel.webview.postMessage({
          model,
          values,
          note,
          status: status.join(" · ") || t("Draft preview"),
        });
      }

      // Without a feed the states on screen get older. Remember from when.
      function stopFeed(home = current()?.home) {
        if (feed.states && home)
          earlier = { home, states: feed.states, at: Date.now() };
        feed.stop();
      }

      function stop() {
        version++;
        clearTimeout(timer);
        stopFeed();
      }

      function layout(text: string) {
        const model = previewModel(text, offset, chosen?.index, chosen?.name);
        const name = model.tabs[model.index];
        // A view can be missing halfway through an edit. Wait for it.
        if (!chosen || chosen.index === model.index || chosen.name === name)
          chosen = { index: model.index, name };
        return model;
      }

      async function update() {
        clearTimeout(timer);
        const request = ++version;
        const valid = () =>
          request === version && open === panel && panel.visible;
        if (!valid()) return;

        let source: CompletionSource | undefined;
        try {
          let model: Model;
          try {
            if (doc.isClosed) throw Error(t("The file is closed."));
            source = await resolve(doc, 0);
            if (!valid()) return;
            if (source?.kind !== "dashboard" || !source.current())
              throw Error(
                t(
                  "Open a dashboard draft or a recognized YAML dashboard to preview it.",
                ),
              );
            model = layout(source.text);
            worked = source.text;
            note = "";
          } catch (error) {
            if (!valid()) return;
            if (worked === undefined) throw error;
            model = layout(worked);
            note = reason(error);
          }

          const known = new Set(ids);
          if (
            model.ids.length !== ids.length ||
            model.ids.some((id) => !known.has(id))
          )
            stopFeed();
          if (!source?.data) stopFeed();
          ids = model.ids;
          send(model);
          if (!source) return;

          // Limit the subscription to known IDs even for unsaved managed drafts.
          const linked = { ...source, documentEntities: () => [] };
          await feed.follow(linked, workspace.isTrusted ? ids : []);
          if (valid() && feed.states) send();
        } catch (error) {
          if (!valid()) return;
          stopFeed();
          ids = [];
          void panel.webview.postMessage({
            navigation:
              error instanceof ViewLimitError ? error.navigation : undefined,
            error: reason(error),
          });
        }
      }

      function updateSoon() {
        version++;
        clearTimeout(timer);
        timer = setTimeout(() => void update(), 250);
      }

      const sameFile = (other: TextDocument) =>
        other.uri.toString() === uri.toString();
      let visible = panel.visible;
      const subscriptions = [
        workspace.onDidChangeTextDocument((event) => {
          if (
            sameFile(event.document) &&
            panel.visible &&
            event.contentChanges.length
          )
            updateSoon();
        }),
        // Changing the language of a file closes and opens it as well.
        workspace.onDidOpenTextDocument((opened) => {
          if (!sameFile(opened)) return;
          doc = opened;
          if (panel.visible) updateSoon();
        }),
        workspace.onDidCloseTextDocument((closed) => {
          if (sameFile(closed) && panel.visible) updateSoon();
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
            chosen = { index: message };
            void update();
          }
        }),
      ];

      let connection = current();
      let owner = connection?.home;
      changeHome = (home) => {
        if (connection === current() && owner === home) return;
        const previous = owner;
        stopFeed(previous);
        connection = current();
        owner = home;

        // A dropped connection leaves the states of before, with their time.
        // After signing out or in another home nothing of this one stays.
        if (previous && previous !== home) {
          earlier = undefined;
          if (uri.scheme.startsWith("spook")) {
            panel.dispose();
            return;
          }
        }
        if (panel.visible) void update();
      };

      panel.onDidDispose(() => {
        if (open === panel) {
          open = undefined;
          changeHome = undefined;
        }
        version++;
        clearTimeout(timer);
        feed.stop();
        for (const listener of subscriptions) listener.dispose();
      });
      panel.webview.html = previewPage(panel.webview);
    }),
  );
  return (home?: string) => changeHome?.(home);
}

function reason(error: unknown) {
  return error instanceof Error
    ? error.message
    : t("Could not preview this dashboard.");
}
