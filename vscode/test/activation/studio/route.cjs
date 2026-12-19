// Loaded only in the Studio Code Server test process and its extension host.
// The disposable home accepts the same authentication frame as Supervisor.
const home = new URL(process.env.SPOOK_TEST_HOME);
if (home.protocol !== "http:" || home.hostname !== "127.0.0.1")
  throw new Error("Expected a local test home");

globalThis.WebSocket = class extends WebSocket {
  constructor(url, ...options) {
    super(
      url === "ws://supervisor/core/websocket"
        ? "ws://" + home.host + "/api/websocket"
        : url,
      ...options,
    );
  }
};
