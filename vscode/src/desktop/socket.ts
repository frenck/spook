import { WebSocket as NodeSocket } from "ws";

import { passOptions } from "./pass.ts";

// VS Code gives its own `fetch` and the network modules of Node the
// certificates of the system. The WebSocket that is in Node gets them from VS
// Code 1.112 on, and VS Code 1.100 has none. `ws` uses those modules, so a home
// with a certificate of its own works in every version.
export function desktopSocket(url: string): WebSocket {
  const secure = url.startsWith("wss:");
  if (!secure && typeof WebSocket !== "undefined") return new WebSocket(url);
  const socket = new NodeSocket(url, passOptions(url));
  // Closing a pending handshake can emit an EventEmitter error after the
  // protocol has detached its browser-style handlers.
  socket.on("error", () => {});
  return socket as unknown as WebSocket;
}
