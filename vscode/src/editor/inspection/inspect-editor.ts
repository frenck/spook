import {
  commands,
  env,
  type ExtensionContext,
  type TextDocument,
  type TextEditor,
  Uri,
  window,
} from "vscode";

import { browserHome } from "../../connection/browser.ts";
import type { Remote } from "../../connection/session.ts";
import { setContext } from "../../context-key.ts";
import { t } from "../../i18n.ts";
import { savedViewPath } from "../dashboards/dashboard-routes.ts";
import {
  type DocumentKind,
  type Draft,
  type EditorAPI,
  render,
} from "../drafts/draft.ts";
import { requireSpook } from "../too-old.ts";
import { selectionSession } from "./selection-session.ts";

function cannotOpen(kind: DocumentKind) {
  if (kind === "automation")
    return t("Cannot open this automation ID in the browser.");
  if (kind === "scene") return t("Cannot open this scene ID in the browser.");
  return t("Cannot open this script ID in the browser.");
}

// Where the frontend of Home Assistant has the editor of this draft.
function editorRoute(
  { kind, key, ref }: Draft,
  { document: doc, selection }: TextEditor,
  saved: string,
) {
  if (kind === "dashboard") {
    const offset = doc.offsetAt(selection.active);
    const view = savedViewPath(doc.getText(), offset, saved, ref.id);
    return view?.slice(1) ?? ref.id;
  }
  if (!key || key === "." || key === ".." || /[/?#\\]/.test(key))
    throw new Error(cannotOpen(kind));
  return "config/" + kind + "/edit/" + encodeURIComponent(key);
}

// Whether the browser of VS Code took it.
async function openBeside(url: string, active: () => boolean) {
  const browser = "workbench.action.browser.open";
  try {
    const available = (await commands.getCommands(true)).includes(browser);
    if (!available || !active()) return false;
    await commands.executeCommand(browser, { url, openToSide: true });
    return true;
  } catch {
    // Some hosts advertise the browser but cannot open it. The browser of the
    // computer gets the same address then, with the same session.
    return false;
  }
}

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
    void setContext("spook.inspecting", false);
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
    if (draft.kind === "script")
      requireSpook(remote, "script.inspect", "inspect");
    stop();
    const id = generation;
    inspected = doc;
    const active = () =>
      id === generation && current() === remote && !doc.isClosed;
    const saved = render((await draft.remote(api)).config);
    const editor = window.activeTextEditor;
    if (!active() || editor?.document !== doc) return;
    const route = editorRoute(draft, editor, saved);
    const base = await browserHome(draft.home);
    if (!base || !active() || window.activeTextEditor !== editor) return;
    const url = new URL(route, base);
    const session = crypto.randomUUID().replaceAll("-", "");
    url.searchParams.set("spook_inspect", session);
    const end = () => {
      if (id === generation) stop();
    };
    const release = await selectionSession({
      client: remote.client,
      session,
      editor,
      draft,
      saved,
      active,
      end,
    });
    if (!release || !active()) {
      release?.();
      return;
    }
    dispose = release;
    // The menus compare this with their own document: it stays on this one.
    void setContext("spook.inspecting", [doc.uri.toString()]);
    try {
      const opened = await openBeside(url.href, active);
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
