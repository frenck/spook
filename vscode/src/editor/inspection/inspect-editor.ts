import { t } from "../../i18n.ts";
import {
  commands,
  env,
  Uri,
  window,
  type ExtensionContext,
  type TextDocument,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import { browserHome } from "../../connection/browser.ts";
import { savedViewPath } from "../dashboards/dashboard-routes.ts";
import { render, type Draft, type EditorAPI } from "../drafts/draft.ts";
import { previewSession } from "./preview-session.ts";
import { selectionSession } from "./selection-session.ts";

export function registerInspection(
  context: ExtensionContext,
  api: EditorAPI,
  current: () => Remote | undefined,
) {
  let generation = 0;
  let inspected: TextDocument | undefined;
  let dispose: (() => void) | undefined;

  function stop() {
    generation++;
    dispose?.();
    dispose = undefined;
    inspected = undefined;
    void commands.executeCommand("setContext", "spook.inspecting", false);
  }

  context.subscriptions.push(
    { dispose: stop },
    commands.registerCommand("spook.stopInspection", stop),
  );

  async function start(doc: TextDocument, draft: Draft, preview = false) {
    const remote = current();
    if (!remote || remote.home !== draft.home)
      throw new Error(t("Connect to the home that owns this draft first."));
    if (!remote.client.result.capabilities.includes("editor.inspect"))
      throw new Error(t("Update Spook in Home Assistant to use inspection."));
    const client = remote.client;
    const kind = draft.kind;
    if (
      kind === "script" &&
      !client.result.capabilities.includes("script.inspect")
    )
      throw new Error(t("Update Spook in Home Assistant to inspect scripts."));
    if (
      preview &&
      (kind !== "dashboard" ||
        !client.result.capabilities.includes("editor.preview_card"))
    )
      throw new Error(
        t(
          "Open a dashboard with a version of Spook that supports card previews.",
        ),
      );
    stop();
    const id = generation;
    inspected = doc;
    const active = () =>
      id === generation && current() === remote && !doc.isClosed;
    const saved = render((await draft.remote(api)).config);
    const editor = window.activeTextEditor;
    if (!active() || editor?.document !== doc) return;
    const key = draft.key;
    if (
      kind !== "dashboard" &&
      (!key || key === "." || key === ".." || /[/?#\\]/.test(key))
    )
      throw new Error(
        kind === "automation"
          ? t("Cannot open this automation ID in the browser.")
          : kind === "scene"
            ? t("Cannot open this scene ID in the browser.")
            : t("Cannot open this script ID in the browser."),
      );
    const route =
      kind !== "dashboard"
        ? "config/" + kind + "/edit/" + encodeURIComponent(key)
        : (savedViewPath(
            doc.getText(),
            doc.offsetAt(editor.selection.active),
            saved,
            draft.ref.id,
          )?.slice(1) ?? draft.ref.id);
    const base = await browserHome(draft.home);
    if (!base || !active() || window.activeTextEditor !== editor) return;
    const url = new URL(route, base);
    const session = crypto.randomUUID().replaceAll("-", "");
    url.searchParams.set("spook_inspect", session);
    if (preview) url.searchParams.set("spook_preview", "card");
    const end = () => {
      if (id === generation) stop();
    };
    let browserTab: typeof window.tabGroups.activeTabGroup.activeTab;
    const ready = () => {
      // A slow sign-in must not take focus from an unrelated editor.
      if (
        active() &&
        browserTab &&
        browserTab === window.tabGroups.activeTabGroup.activeTab &&
        window.visibleTextEditors.includes(editor)
      )
        void window.showTextDocument(doc, {
          viewColumn: editor.viewColumn,
          preview: false,
        });
    };
    const release = preview
      ? await previewSession(client, session, doc, ready, end)
      : await selectionSession(
          client,
          session,
          editor,
          draft,
          saved,
          active,
          end,
        );
    if (!release || !active()) {
      release?.();
      return;
    }
    dispose = release;
    // The menus compare this with their own document: it stays on this one.
    void commands.executeCommand("setContext", "spook.inspecting", [
      doc.uri.toString(),
    ]);
    try {
      const browser = "workbench.action.browser.open";
      let opened = false;
      try {
        const available = (await commands.getCommands(true)).includes(browser);
        if (!active()) return end();
        if (available) {
          await commands.executeCommand(browser, {
            url: url.href,
            openToSide: true,
          });
          opened = true;
        }
      } catch {
        // Some hosts advertise the browser but cannot open it. Keep the
        // same pairing session and the user's validated browser address.
      }
      if (!active()) return end();
      if (opened) {
        browserTab = window.tabGroups.activeTabGroup.activeTab;
        return;
      }
      const external = await env.openExternal(Uri.parse(url.href));
      if (!active()) return end();
      if (!external) throw new Error(t("Could not open Home Assistant."));
    } catch (error) {
      if (!active()) return end();
      end();
      throw error;
    }
  }
  return {
    start,
    preview: (doc: TextDocument, draft: Draft) => start(doc, draft, true),
    stop,
    changed(doc: TextDocument) {
      if (doc === inspected) stop();
    },
  };
}
