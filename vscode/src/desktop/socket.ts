import { WebSocket as NodeSocket } from "ws";

// VS Code 1.100 embeds Node 20 without the browser WebSocket constructor.
// Keep the fallback local to this extension, including on reconnect.
export function desktopSocket(url: string): WebSocket {
  if (typeof WebSocket !== "undefined") return new WebSocket(url);
  const socket = new NodeSocket(url, { perMessageDeflate: false });
  // Closing a pending handshake can emit an EventEmitter error after the
  // protocol has detached its browser-style handlers.
  socket.on("error", () => {});
  return socket as unknown as WebSocket;
}
