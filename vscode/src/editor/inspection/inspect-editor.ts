import {
  commands,
  env,
  type ExtensionContext,
  type TextDocument,
  Uri,
  window,
} from "vscode";

import { browserHome } from "../../connection/browser.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { savedViewPath } from "../dashboards/dashboard-routes.ts";
import { type Draft, type EditorAPI, render } from "../drafts/draft.ts";
import { requireSpook } from "../too-old.ts";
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

  async function start(doc: TextDocument, draft: Draft) {
    const remote = current();
    if (!remote || remote.home !== draft.home)
      throw new Error(t("Connect to the home that owns this draft first."));
    requireSpook(remote, "editor.inspect", "inspect");
    const client = remote.client;
    const kind = draft.kind;
    if (kind === "script") requireSpook(remote, "script.inspect", "inspect");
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
    const end = () => {
      if (id === generation) stop();
    };
    const release = await selectionSession(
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
      if (opened) return;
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
    stop,
    changed(doc: TextDocument) {
      if (doc === inspected) stop();
    },
  };
}
