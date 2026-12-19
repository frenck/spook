import { window, workspace, type TextDocument } from "vscode";
import type { EditorClient } from "../../protocol/client.ts";
import { previewCard } from "./card-preview.ts";

// The paired browser requests the initial card after sign-in. No draft is
// sent while it is absent or stored for replay on the Home Assistant side.
export async function previewSession(
  client: EditorClient,
  session: string,
  doc: TextDocument,
  ready: () => void,
  end: () => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let previous: string | undefined;
  let connected = false;
  function refresh() {
    clearTimeout(timer);
    if (!connected) return;
    timer = setTimeout(() => {
      const editor = window.visibleTextEditors.find((e) => e.document === doc);
      const card = editor
        ? previewCard(doc.getText(), doc.offsetAt(editor.selection.active))
        : null;
      const next = JSON.stringify(card);
      if (previous === next) return;
      previous = next;
      void client
        .request("spook/editor/preview_card", { session, card })
        .catch(() => {
          if (connected) end();
        });
    }, 300);
  }

  const unsubscribe = await client.subscribe(
    "spook/editor/inspect",
    { session, side: "editor", preview: true },
    (event) => {
      if (!event || typeof event !== "object") return;
      if ("not_loaded" in event || ("ready" in event && !event.ready)) {
        end();
        return;
      }
      if ("ready" in event && event.ready === true) {
        connected = true;
        ready();
        refresh();
      }
    },
  );
  const listeners = [
    window.onDidChangeTextEditorSelection((event) => {
      if (event.textEditor.document === doc) refresh();
    }),
    workspace.onDidChangeTextDocument((event) => {
      if (event.document === doc) refresh();
    }),
    window.onDidChangeVisibleTextEditors(refresh),
    workspace.onDidCloseTextDocument((closed) => {
      if (closed === doc) end();
    }),
  ];
  return () => {
    connected = false;
    clearTimeout(timer);
    for (const listener of listeners) listener.dispose();
    unsubscribe();
  };
}
