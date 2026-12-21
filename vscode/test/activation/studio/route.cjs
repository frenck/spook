// Loaded only in the Studio Code Server test process and its extension host.
// The disposable home accepts the same authentication frame as Supervisor.
const { appendFileSync, existsSync, readFileSync } = require("node:fs");
const traffic = process.env.SPOOK_TEST_TRAFFIC;
const journal = process.env.SPOOK_TEST_SAVE_JOURNAL;
const observer = journal && journal + ".observer";
const pairLog = process.env.SPOOK_TEST_PAIR_LOG;
const mixedSecret = process.env.SPOOK_TEST_MIXED_SECRET;
const appToken = process.env.HASS_TOKEN;
function rejectDisclosure() {
  // A caught extension error must still fail the test without logging data.
  appendFileSync(pairLog + ".secret", ".");
  throw new Error("Blocked a secret in an outbound WebSocket request");
}

function checkDisclosure(text, supervisorAuth = false) {
  if (!pairLog) return;
  if (mixedSecret && text.includes(mixedSecret)) rejectDisclosure();
  if (!supervisorAuth) {
    if (appToken && text.includes(appToken)) rejectDisclosure();
    return;
  }
  // A replacement home must never receive the previous home's credential.
  const message = frame(text);
  if (
    !appToken ||
    message?.type !== "auth" ||
    message.access_token !== appToken ||
    Object.keys(message).length !== 2 ||
    text.indexOf(appToken) !== text.lastIndexOf(appToken)
  )
    rejectDisclosure();
}
function journalText() {
  if (!journal) return;
  try {
    return readFileSync(journal, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
function lateJournal() {
  const text = journalText();
  if (text?.startsWith("late\n")) return text;
}
function denying() {
  return journalText()?.startsWith("deny\n");
}
const validVersion = (value) =>
  typeof value === "string" && /^\d+\.\d+\.\d+(?:-beta\.[1-9]\d*|\.beta[1-9]\d*)?$/.test(value);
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
  #late;
  #denied = false;
  #pair;
  #observe = false;
  #firstFrame = true;
  #network;
  #live;
  #imports;
  constructor(url, ...options) {
    checkDisclosure(String(url));
    super(
      url === "ws://supervisor/core/websocket"
        ? "ws://" + home.host + "/api/websocket"
        : url,
      ...options,
    );
    if ((!journal && !pairLog) || url !== "ws://supervisor/core/websocket")
      return;
    this.#observe = true;
    if (traffic && existsSync(traffic + ".cpu"))
      require("./cpu.cjs")(traffic + ".cpu");
    if (traffic && existsSync(traffic + ".memory")) {
      require("./memory.cjs")(this, traffic);
      this.#live = new Set();
    }
    if (traffic && existsSync(traffic + ".network")) {
      this.#network = readFileSync(traffic + ".network", "utf8");
      this.addEventListener("close", () =>
        appendFileSync(traffic + ".closed", "."),
      );
      if (this.#network === "slow") {
        const timer = setInterval(() => {
          if (existsSync(traffic + ".disconnect")) this.close();
        }, 50);
        timer.unref();
        this.addEventListener("close", () => clearInterval(timer));
      }
    }
    if (observer && existsSync(observer))
      appendFileSync(observer, "reconnect\n");
    this.addEventListener("message", (event) => {
      if (!this.#pair && this.#drop === undefined && this.#late === undefined)
        return;
      const reply = frame(event.data);
      if (reply?.type !== "result") return;
      if (this.#late !== undefined && reply.id === this.#late) {
        this.#late = undefined;
        if (reply.success !== true || !lateJournal()) return;
        event.stopImmediatePropagation();
        appendFileSync(journal, "held\n");
        const deadline = Date.now() + 30000;
        const timer = setInterval(() => {
          const log = lateJournal();
          if (
            log &&
            !log.includes("release\n") &&
            Date.now() < deadline &&
            this.readyState === WebSocket.OPEN
          )
            return;
          clearInterval(timer);
          if (!log?.includes("release\n") || this.readyState !== WebSocket.OPEN)
            return;
          reply.result.loaded = false;
          reply.result.load_error = "Simulated reload failure.";
          this.dispatchEvent(
            new MessageEvent("message", { data: JSON.stringify(reply) }),
          );
        }, 25);
        timer.unref();
        return;
      }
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

  #reject(id) {
    const reply = JSON.stringify({
      id,
      type: "result",
      success: false,
      error: { code: "unauthorized", message: "Unauthorized" },
    });
    queueMicrotask(() =>
      this.dispatchEvent(new MessageEvent("message", { data: reply })),
    );
  }

  send(data) {
    // Only the first Supervisor frame may carry the app credential.
    // Also check sockets that were never routed to the disposable home.
    checkDisclosure(String(data), this.#observe && this.#firstFrame);
    this.#firstFrame = false;
    // Keep only the negotiated versions and the journal's operation names.
    const log = this.#observe ? journalText() : undefined;
    const recording = log !== undefined;
    const testing = this.#observe && observer && existsSync(observer);
    if (testing || recording || (this.#observe && pairLog)) {
      const request = frame(data);
      const kind =
        (recording && /^(script|dashboard)\n/.exec(log)?.[1]) || "automation";
      if (journal && existsSync(journal + ".imports")) {
        if (
          request?.type === "config_entries/subscribe" &&
          !request.type_filter
        ) {
          this.#imports = request.id;
          appendFileSync(journal + ".imports", "+");
        } else if (
          this.#imports &&
          request?.type === "unsubscribe_events" &&
          request.subscription === this.#imports
        ) {
          this.#imports = undefined;
          appendFileSync(journal + ".imports", "-");
        }
      }
      if (this.#live && request) {
        if (
          ["subscribe_trigger", "subscribe_condition"].includes(request.type)
        ) {
          this.#live.add(request.id);
          appendFileSync(
            traffic + ".live",
            request.type === "subscribe_trigger" ? "T" : "C",
          );
        } else if (
          request.type === "unsubscribe_events" &&
          this.#live.delete(request.subscription)
        ) {
          appendFileSync(traffic + ".live", "-");
        }
      }
      if (testing) {
        if (
          request?.type === "subscribe_condition" &&
          request.condition?.condition === "time" &&
          request.condition.after === "21:30:00" &&
          request.condition.before === "07:30:00" &&
          !readFileSync(observer, "utf8").includes("denied\n")
        ) {
          appendFileSync(observer, "denied\n");
          this.addEventListener(
            "close",
            () => {
              if (existsSync(observer)) appendFileSync(observer, "closed\n");
            },
            { once: true },
          );
          return this.#reject(request.id);
        }
        if (
          request?.type === "spook/editor/save_" + kind &&
          request.key === "1234567890123"
        )
          appendFileSync(observer, "save\n");
      }
      if (
        request?.type === "spook/editor/compatibility" &&
        Number.isSafeInteger(request.id) &&
        request.id > 0 &&
        validVersion(request.version)
      ) {
        this.#pair = { id: request.id, extension: request.version };
      } else if (recording && request?.type === "spook/editor/save_" + kind) {
        const late = lateJournal();
        if (late) {
          if (request.key === "1234567890123" && !late.includes("save\n"))
            this.#late = request.id;
          appendFileSync(journal, "save\n");
        } else if (denying()) {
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
          return this.#reject(request.id);
        } else {
          appendFileSync(journal, "save\n");
          this.#drop = request.id;
        }
      } else if (
        request?.type === "spook/editor/open_" + kind &&
        recording &&
        !denying() &&
        (kind === "dashboard"
          ? request.url_path === "browser-test"
          : request.entity_id === kind + ".browser_smoke")
      ) {
        appendFileSync(journal, "read\n");
      }
    }
    if (this.#network === "offline") {
      appendFileSync(traffic + ".offline", ".");
      this.close();
      return;
    }
    if (this.#network === "slow") {
      setTimeout(() => {
        if (this.readyState !== WebSocket.OPEN) return;
        super.send(data);
        appendFileSync(traffic, ".");
      }, 150);
      return;
    }
    super.send(data);
    if (traffic && this.#observe) appendFileSync(traffic, ".");
  }
};
