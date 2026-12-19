// Loaded only in the Studio Code Server test process and its extension host.
// The disposable home accepts the same authentication frame as Supervisor.
const { appendFileSync, existsSync } = require("node:fs");
const journal = process.env.SPOOK_TEST_SAVE_JOURNAL;
const home = new URL(process.env.SPOOK_TEST_HOME);
if (home.protocol !== "http:" || home.hostname !== "127.0.0.1")
  throw new Error("Expected a local test home");

globalThis.WebSocket = class extends WebSocket {
  #drop;
  #observe = false;
  constructor(url, ...options) {
    super(
      url === "ws://supervisor/core/websocket"
        ? "ws://" + home.host + "/api/websocket"
        : url,
      ...options,
    );
    if (!journal || url !== "ws://supervisor/core/websocket") return;
    this.#observe = true;
    this.addEventListener("message", (event) => {
      if (this.#drop === undefined) return;
      const reply = JSON.parse(event.data);
      if (
        reply.type !== "result" ||
        reply.id !== this.#drop ||
        reply.success !== true
      )
        return;
      event.stopImmediatePropagation();
      appendFileSync(journal, "dropped\n");
      this.close();
    });
  }

  send(data) {
    // Record operation names only, never payloads, credentials or responses.
    if (this.#observe && existsSync(journal)) {
      const request = JSON.parse(data);
      if (request.type === "spook/editor/save_automation") {
        appendFileSync(journal, "save\n");
        this.#drop = request.id;
      } else if (
        request.type === "spook/editor/open_automation" &&
        request.entity_id === "automation.browser_smoke"
      ) {
        appendFileSync(journal, "read\n");
      }
    }
    super.send(data);
  }
};
