const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const { join } = require("node:path");

// Simulate another desktop window changing the shared secret while the
// packaged extension is connected. All network traffic stays in this stub.
module.exports = function savedLogin(t, h, root) {
  const ctx = h.extensionContext;
  const contract = require(join(root, "dist/contract.json")),
    home = "http://localhost:8123/";
  h.api.RelativePattern = class {};
  h.api.workspace.workspaceFolders = [
    { uri: { scheme: "dummy", path: "/test", toString: () => "dummy:/test" } },
  ];
  h.api.workspace.fs = {
    readFile: async () => Buffer.from(JSON.stringify(contract)),
  };
  ctx.workspaceState.get = (key, def) =>
    key === "spook.connectedHome" ? home : def;
  const { WebSocket, fetch } = globalThis;
  t.after(() => {
    globalThis.WebSocket = WebSocket;
    globalThis.fetch = fetch;
  });
  const login = {
    home,
    name: "first",
    clientId: "editor",
    refreshToken: "fake",
  };
  let opens = 0,
    closes = 0;
  const listeners = new Set();
  ctx.secrets.get = async (key) =>
    key === "spook.session" ? JSON.stringify([login]) : undefined;
  ctx.secrets.onDidChange = (fn) => {
    listeners.add(fn);
    return {
      dispose() {
        listeners.delete(fn);
      },
    };
  };
  const notify = async () =>
    Promise.all([...listeners].map((fn) => fn({ key: "spook.session" })));
  global.fetch = async (url, { body }) => {
    if (url.href === home + "api/spook/editor/proof") {
      const { nonce, address } = JSON.parse(body);
      const answer = ["spook editor proof: answer", nonce, address];
      const proof = createHmac("sha256", login.refreshToken)
        .update(answer.join("\n"))
        .digest("hex");
      return Response.json({ proof });
    }
    assert.equal(url.href, home + "auth/token");
    return Response.json({ access_token: "test-access" });
  };
  global.WebSocket = class {
    constructor() {
      opens++;
      this.receive({
        type: "auth_required",
        ha_version: contract.homeassistant_min,
      });
    }
    receive(frame) {
      queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(frame) }));
    }
    send(data) {
      const { type, id } = JSON.parse(data);
      if (type === "auth")
        return this.receive({
          type: "auth_ok",
          ha_version: contract.homeassistant_min,
        });
      const results = {
        "auth/current_user": {
          id: "1234567890abcdef1234567890abcdef",
          is_admin: true,
          is_owner: true,
        },
        "spook/editor/compatibility": {
          ...contract,
          protocol: contract.protocol_max,
          capabilities: ["editor.files"],
          version: ctx.extension.packageJSON.version,
          reason: null,
        },
        get_config: { location_name: "Mock", components: ["spook"] },
      };
      this.receive({
        type: "result",
        id,
        success: true,
        result: results[type] ?? [],
      });
    }
    close() {
      closes++;
    }
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  return async () => {
    for (let i = 0; i < 60 && !h.context.get("spook.connected"); i++)
      await wait(50);

    assert.equal(h.context.get("spook.connected"), true);
    const listening = listeners.size;
    login.name = "second";
    await notify();
    assert.equal(closes, 0);
    login.refreshToken = "new";
    await notify();
    // Only the one of this sign-in is gone.
    assert.equal(listeners.size, listening - 1);
    assert.equal(h.context.get("spook.connected"), false);
    assert.equal(opens, 1);
    assert.equal(closes, 1);
  };
};
