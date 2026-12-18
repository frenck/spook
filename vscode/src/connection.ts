import { check, request, type Contract } from "./compatibility.ts";

export class AuthenticationError extends Error {}

export function plainLAN(url: URL) {
  return (
    url.protocol === "http:" &&
    (url.hostname.endsWith(".local") ||
      /^(?:10\.\d+|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(
        url.hostname,
      ))
  );
}

export function homeURL(address: string): string {
  const url = new URL(address);
  const local =
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || plainLAN(url);
  if (
    (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("Invalid Home Assistant address");
  }
  url.pathname = url.pathname.replace(/\/+$/, "") + "/";
  return url.href;
}

export function endpoint(address: string): string {
  const url = new URL("api/websocket", homeURL(address));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}

export async function connect(
  socket: WebSocket,
  token: string,
  version: string,
  contract: Contract,
) {
  let homeassistant = "";
  let sent = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await new Promise<ReturnType<typeof check>>(
      (resolve, reject) => {
        const fail = () => reject(new Error("Connection failed"));
        timeout = setTimeout(fail, 15000);
        socket.onerror = socket.onclose = fail;
        socket.onmessage = ({ data }) => {
          try {
            const message = JSON.parse(data);
            if (!sent && message.type === "auth_required") {
              sent = true;
              socket.send(
                JSON.stringify({ type: "auth", access_token: token }),
              );
            } else if (
              sent &&
              !homeassistant &&
              message.type === "auth_invalid"
            ) {
              reject(
                new AuthenticationError(
                  "Home Assistant rejected the access token.",
                ),
              );
            } else if (
              sent &&
              !homeassistant &&
              message.type === "auth_ok" &&
              typeof message.ha_version === "string" &&
              message.ha_version
            ) {
              homeassistant = message.ha_version;
              socket.send(
                JSON.stringify({ id: 1, ...request(version, contract) }),
              );
            } else if (
              homeassistant &&
              message.type === "result" &&
              message.id === 1
            ) {
              resolve(check(homeassistant, contract, message));
            } else {
              fail();
            }
          } catch {
            fail();
          }
        };
      },
    );
    return { homeassistant, result };
  } finally {
    clearTimeout(timeout);
    socket.onmessage = socket.onerror = socket.onclose = null;
    socket.close();
  }
}
