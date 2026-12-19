// Loaded only in the Studio Code Server test process and its extension host.
// The disposable home accepts the same authentication frame as Supervisor.
const { appendFileSync, existsSync, readFileSync } = require("node:fs");
const traffic = process.env.SPOOK_TEST_TRAFFIC;
const journal = process.env.SPOOK_TEST_SAVE_JOURNAL;
const pairLog = process.env.SPOOK_TEST_PAIR_LOG;
function denying() {
  return (
    journal &&
    existsSync(journal) &&
    readFileSync(journal, "utf8").startsWith("deny\n")
  );
}
const validVersion = (value) =>
  typeof value === "string" && /^\d+\.\d+\.\d+$/.test(value);
function frame(data) {
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}
const home = new URL(process.env.SPOOK_TEST_HOME);
if (home.protocol !== "http:" || home.hostname !== "127.0.0.1")
  throw new Error("Expected a local test home");

globalThis.WebSocket = class extends WebSocket {
  #drop;
  #denied = false;
  #pair;
  #observe = false;
  constructor(url, ...options) {
    super(
      url === "ws://supervisor/core/websocket"
        ? "ws://" + home.host + "/api/websocket"
        : url,
      ...options,
    );
    if ((!journal && !pairLog) || url !== "ws://supervisor/core/websocket")
      return;
    this.#observe = true;
    this.addEventListener("message", (event) => {
      if (!this.#pair && this.#drop === undefined) return;
      const reply = frame(event.data);
      if (reply?.type !== "result") return;
      if (this.#pair && reply.id === this.#pair.id) {
        const { extension } = this.#pair;
        this.#pair = undefined;
        const { version: integration, protocol, reason } = reply.result ?? {};
        if (
          reply.success === true &&
          reason === null &&
          validVersion(integration) &&
          Number.isSafeInteger(protocol) &&
          protocol > 0
        ) {
          if (denying()) appendFileSync(journal, "negotiated\n");
          if (pairLog)
            appendFileSync(
              pairLog,
              JSON.stringify({ extension, integration, protocol }) + "\n",
            );
        }
        return;
      }
      if (
        this.#drop === undefined ||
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
    // Keep only the negotiated versions and the journal's operation names.
    const recording = this.#observe && journal && existsSync(journal);
    if (recording || (this.#observe && pairLog)) {
      const request = frame(data);
      if (
        request?.type === "spook/editor/compatibility" &&
        Number.isSafeInteger(request.id) &&
        request.id > 0 &&
        validVersion(request.version)
      ) {
        this.#pair = { id: request.id, extension: request.version };
      } else if (
        recording &&
        request?.type === "spook/editor/save_automation"
      ) {
        if (denying()) {
          appendFileSync(journal, "denied\n");
          if (!this.#denied) {
            this.#denied = true;
            this.addEventListener(
              "close",
              () => {
                if (denying()) appendFileSync(journal, "closed\n");
              },
              { once: true },
            );
          }
          const reply = JSON.stringify({
            id: request.id,
            type: "result",
            success: false,
            error: { code: "unauthorized", message: "Unauthorized" },
          });
          queueMicrotask(() =>
            this.dispatchEvent(new MessageEvent("message", { data: reply })),
          );
          return;
        }
        appendFileSync(journal, "save\n");
        this.#drop = request.id;
      } else if (
        request?.type === "spook/editor/open_automation" &&
        recording &&
        !denying() &&
        request.entity_id === "automation.browser_smoke"
      ) {
        appendFileSync(journal, "read\n");
      }
    }
    super.send(data);
    if (traffic && this.#observe) appendFileSync(traffic, ".");
  }
};
