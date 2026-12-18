import { check, request, type Contract } from "./compatibility.ts";

export class AuthenticationError extends Error {
  readonly code = "auth_invalid";
}

export async function negotiate(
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
        timeout = setTimeout(
          () =>
            reject(new DOMException("Connection timed out", "TimeoutError")),
          15000,
        );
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
                  "Home Assistant rejected this session. Sign in again.",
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
  }
}
