import { t } from "../i18n.ts";
import { check, type Contract, request } from "./compatibility.ts";

export class AuthenticationError extends Error {
  readonly code = "auth_invalid";
}

export class InvalidHandshake extends Error {}

export async function negotiate(
  socket: WebSocket,
  token: string,
  version: string,
  contract: Contract,
  signal?: AbortSignal,
) {
  let abort: (() => void) | undefined;
  let homeassistant = "";
  let sent = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await new Promise<ReturnType<typeof check>>(
      (resolve, reject) => {
        const fail = () => reject(new Error(t("Connection failed")));
        abort = fail;
        if (signal?.aborted) return fail();
        signal?.addEventListener("abort", fail, { once: true });
        timeout = setTimeout(
          () =>
            reject(new DOMException(t("Connection timed out"), "TimeoutError")),
          15000,
        );
        socket.onerror = socket.onclose = fail;
        socket.onmessage = ({ data }) => {
          if (signal?.aborted) return;
          let message;
          try {
            message = JSON.parse(data);
          } catch {
            reject(new InvalidHandshake());
            return;
          }
          if (!message) return reject(new InvalidHandshake());
          try {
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
                  t("Home Assistant rejected this session. Sign in again."),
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
              reject(new InvalidHandshake());
            }
          } catch {
            fail();
          }
        };
      },
    );
    return { homeassistant, result };
  } finally {
    if (abort) signal?.removeEventListener("abort", abort);
    clearTimeout(timeout);
    socket.onmessage = socket.onerror = socket.onclose = null;
  }
}
