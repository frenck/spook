import {
  commands,
  env,
  languages,
  Range,
  Selection,
  TextEditorRevealType,
  Uri,
  window,
  workspace,
  type ExtensionContext,
  type TextDocument,
} from "vscode";
import type { Remote } from "../connection/session.ts";
import { homeURL } from "../connection/home.ts";
import { savedViewPath } from "./dashboard-routes.ts";
import { render, type Draft, type EditorAPI } from "./draft.ts";
import { inspectionPath, inspectionRange } from "./inspection.ts";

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
      throw new Error("Connect to the home that owns this draft first.");
    if (!remote.client.result.capabilities.includes("editor.inspect"))
      throw new Error("Update Spook in Home Assistant to use inspection.");
    const client = remote.client;
    const kind = draft.kind;
    if (kind === "script")
      throw new Error("Select an automation or dashboard.");
    stop();
    const id = generation;
    inspected = doc;
    const saved = render((await draft.remote(api)).config);
    const editor = window.activeTextEditor;
    if (id !== generation || editor?.document !== doc) return;
    const key = draft.key;
    if (
      kind === "automation" &&
      (!key || key === "." || key === ".." || /[/?#\\]/.test(key))
    )
      throw new Error("Cannot open this automation ID in the browser.");
    const route =
      kind === "automation"
        ? "config/automation/edit/" + encodeURIComponent(key)
        : (savedViewPath(
            doc.getText(),
            doc.offsetAt(editor.selection.active),
            saved,
            draft.ref.id,
          )?.slice(1) ?? draft.ref.id);
    const url = new URL(route, homeURL(draft.home));
    const session = crypto.randomUUID().replaceAll("-", "");
    url.searchParams.set("spook_inspect", session);
    const fields = { session, side: "editor" };
    const revision = draft.revision;
    const unsubscribe = await client.subscribe(
      "spook/editor/inspect",
      fields,
      (event) => {
        if (id !== generation || !event || typeof event !== "object") return;
        if ("not_loaded" in event || draft.revision !== revision) {
          stop();
          return;
        }
        if (
          !("path" in event) ||
          !Array.isArray(event.path) ||
          !event.path.length
        )
          return;
        const version = doc.version;
        const span = inspectionRange(doc.getText(), event.path, saved, kind);
        if (!span) {
          window.setStatusBarMessage(
            "$(info) No matching item in this draft",
            3000,
          );
          return;
        }
        void window
          .showTextDocument(doc, {
            viewColumn: editor.viewColumn,
            preview: false,
          })
          .then((target) => {
            if (id !== generation || doc.isClosed || doc.version !== version)
              return;
            const range = new Range(
              doc.positionAt(span.start),
              doc.positionAt(span.end),
            );
            target.selection = new Selection(range.start, range.end);
            target.revealRange(
              range,
              TextEditorRevealType.InCenterIfOutsideViewport,
            );
          });
      },
    );
    if (id !== generation || doc.isClosed) {
      unsubscribe();
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let previous = "";
    let restore: ReturnType<typeof setTimeout> | undefined;
    function follow(hover?: number) {
      clearTimeout(restore);
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (id !== generation) return;
        if (draft.revision !== revision) {
          stop();
          return;
        }
        const active = window.visibleTextEditors.find(
          (e) => e.document === doc,
        );
        const path = active
          ? inspectionPath(
              doc.getText(),
              hover ?? doc.offsetAt(active.selection.start),
              saved,
              kind,
            )
          : [];
        // VS Code has no hover-ended event. Return to the caret after a peek.
        if (hover !== undefined) restore = setTimeout(() => follow(), 1800);
        const next = JSON.stringify(path);
        if (next === previous) return;
        previous = next;
        void client
          .request("spook/editor/point", { ...fields, path })
          .catch(() => {
            if (id === generation) stop();
          });
      }, 120);
    }
    const subscriptions = [
      window.onDidChangeTextEditorSelection((e) => {
        if (e.textEditor.document === doc) follow();
      }),
      workspace.onDidChangeTextDocument((e) => {
        if (e.document === doc) follow();
      }),
      workspace.onDidCloseTextDocument((closed) => {
        if (closed === doc) stop();
      }),
      window.onDidChangeVisibleTextEditors(() => follow()),
      languages.registerHoverProvider(
        { scheme: "spook" },
        {
          provideHover(document, position) {
            if (document === doc) follow(doc.offsetAt(position));
            return undefined;
          },
        },
      ),
    ];
    dispose = () => {
      clearTimeout(timer);
      clearTimeout(restore);
      unsubscribe();
      for (const listener of subscriptions) listener.dispose();
    };
    void commands.executeCommand("setContext", "spook.inspecting", true);
    follow();
    try {
      const browser = "workbench.action.browser.open";
      if ((await commands.getCommands(true)).includes(browser))
        await commands.executeCommand(browser, {
          url: url.href,
          openToSide: true,
        });
      else if (!(await env.openExternal(Uri.parse(url.href))))
        throw new Error("Could not open Home Assistant.");
    } catch (error) {
      if (id === generation) stop();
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
