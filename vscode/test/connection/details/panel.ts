import assert from "node:assert/strict";

export function detailsHost(window: { createWebviewPanel?: unknown }) {
  let receive: (action: unknown) => Promise<void>;
  let close: () => void;
  let created = 0;
  let disposed = 0;
  const posted: unknown[] = [];
  const panel = {
    visible: true,
    webview: {
      html: "",
      postMessage(message: unknown) {
        posted.push(message);
      },
      onDidReceiveMessage(handler: typeof receive) {
        receive = handler;
      },
    },
    onDidDispose(handler: typeof close) {
      close = handler;
    },
    dispose() {
      disposed++;
      close();
    },
    reveal() {
      panel.visible = true;
    },
  };
  window.createWebviewPanel = (
    type: string,
    title: string,
    _column: unknown,
    options: unknown,
  ) => {
    assert.equal(type, "spook.connectionDetails");
    assert.equal(title, "Connection Details");
    assert.deepEqual(options, {
      enableScripts: true,
      localResourceRoots: [],
      enableCommandUris: false,
    });
    created++;
    return panel;
  };
  return {
    panel,
    posted,
    html: () => panel.webview.html,
    send: (action: unknown) => receive(action),
    created: () => created,
    disposed: () => disposed,
  };
}
