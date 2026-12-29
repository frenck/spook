import { t } from "../i18n.ts";
import { editorError } from "../protocol/client.ts";
import { HomeAssistantUpgrade } from "../protocol/compatibility.ts";
import { answerLost, errorCode } from "../protocol/values.ts";
import { type Address, loopback, plainLAN, studioHome } from "./home.ts";
import { HomeProblem, type Way } from "./home-problem.ts";

export type ConnectionProbe = (
  address: Address,
  signal?: AbortSignal,
) => Promise<
  | "upgraded"
  | "refused"
  | "unavailable"
  // Something in front of Home Assistant wants a sign-in of its own.
  | "guarded"
  // It wants a client certificate, and says so on a page.
  | "certificate"
  // It does not take the one it got, or it got none.
  | "other_certificate"
>;

const unreachable = () =>
  t(
    "Cannot reach Home Assistant. Check the address and port from the machine running the extension.",
  );
const unavailable = () =>
  t("Home Assistant is unavailable. Check that it is running and try again.");

function networkFailure(error: unknown) {
  if (!(error instanceof Error)) return;
  if (error.name === "TimeoutError") return editorError("timeout").message;
  if (!("code" in error) || typeof error.code !== "string") return;
  switch (error.code) {
    case "ETIMEDOUT":
    case "UND_ERR_CONNECT_TIMEOUT":
      return editorError("timeout").message;
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return t(
        "Cannot resolve the Home Assistant hostname. Check the hostname from the machine running the extension.",
      );
    case "ENETUNREACH":
    case "EHOSTUNREACH":
    case "ECONNREFUSED":
      return unreachable();
    case "DEPTH_ZERO_SELF_SIGNED_CERT":
    case "SELF_SIGNED_CERT_IN_CHAIN":
    case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
    case "UNABLE_TO_GET_ISSUER_CERT":
    case "UNABLE_TO_GET_ISSUER_CERT_LOCALLY":
    case "ERR_TLS_CERT_ALTNAME_INVALID":
    case "CERT_HAS_EXPIRED":
    case "CERT_NOT_YET_VALID":
    case "CERT_REVOKED":
    case "CERT_UNTRUSTED":
      return t(
        "Cannot verify the Home Assistant TLS certificate. Check that the address matches a valid, trusted certificate.",
      );
  }
}

// OpenSSL and the BoringSSL in VS Code have codes of their own for these, and
// often it is EPROTO for everything. Only the text tells them apart.
const refusedCertificate =
  /alert.(?:bad.certificate|unknown.ca|unsupported.certificate|certificate.(?:unknown|expired|revoked)|access.denied)/i;

// What stands between Spook and the home, and what can get Spook past it. Only
// when that is certain enough, as signing in stops here. A message never says
// what the other side sent.
function inTheWay(
  address: Address,
  found: unknown,
): [message: string, ...ways: Way[]] | undefined {
  const text = found instanceof Error ? found.message : "";
  if (found === "certificate" || /alert.certificate.required/i.test(text))
    return [t("This address asks for a client certificate."), "certificate"];
  if (found === "other_certificate" || refusedCertificate.test(text))
    return [
      t(
        "This address does not accept the client certificate, or asks for one.",
      ),
      "certificate",
    ];
  if (found === "guarded")
    return [
      t("Something in front of Home Assistant asks you to sign in first."),
      "headers",
      "certificate",
    ];
  // Before TLS 1.3, this is all that a missing certificate looks like.
  if (/alert.handshake.failure/i.test(text))
    return [
      t(
        "This address refuses a secure connection. It may ask for a client certificate.",
      ),
      "certificate",
    ];
  if (!(found instanceof Error)) return;

  const url = new URL(address);
  if (/wrong.version.number/i.test(text)) {
    url.protocol = "http:";
    return [
      plainLAN(url) || loopback(url)
        ? t("This address does not speak HTTPS. Try it with http://.")
        : t("This address does not speak HTTPS."),
    ];
  }

  // Link takes every connection, and ends it when it cannot pass it on.
  const closed = "code" in found && found.code === "ECONNRESET";
  if (closed && url.hostname.endsWith(".ui.nabu.casa"))
    return [
      t(
        "Home Assistant Link does not reach your home. Check that remote access is on and that Home Assistant is up to date.",
      ),
    ];
  return;
}

export const isInTheWay = (error: unknown) =>
  error instanceof HomeProblem &&
  (error.code === "in_the_way" || error.code === "expired_certificate");

// Looks for a person who asked for the home, and tells what is in the way. A
// home that comes back by itself does without: that only has to keep trying.
export function explaining(probe: ConnectionProbe): ConnectionProbe {
  function check(address: Address, found: unknown) {
    const [message, ...ways] = inTheWay(address, found) ?? [];
    if (!message) return;
    // Nothing of this goes over a connection that others can read.
    const past = address.startsWith("https:") && ways.length > 0;
    throw new HomeProblem(
      "in_the_way",
      message,
      past ? { address, ways } : undefined,
    );
  }
  return async (address, signal) => {
    const result = await probe(address, signal).catch((error: unknown) => {
      check(address, error);
      throw error;
    });
    check(address, result);
    return result;
  };
}

function eitherCause(error: unknown, check: (error: unknown) => boolean) {
  return check(error) || (error instanceof Error && check(error.cause));
}

const silent = new Set([
  "EAI_AGAIN",
  "ECONNREFUSED",
  "EHOSTDOWN",
  "EHOSTUNREACH",
  "ENETDOWN",
  "ENETUNREACH",
  "ENOTFOUND",
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
]);

// The home was there, and the line broke. Home Assistant that stops does this.
const broken = new Set([
  "ECONNRESET",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_SOCKET",
]);

const hasCode = (error: Error, codes: Set<string>) =>
  "code" in error && codes.has(String(error.code));

// Nothing answers there, as far as this machine can tell.
export function noAnswer(error: unknown) {
  return eitherCause(
    error,
    (cause) =>
      cause instanceof Error &&
      (cause.name === "TimeoutError" || hasCode(cause, silent)),
  );
}

// A network or a home that is gone for now, and can be back in a minute.
export function networkMayPass(error: unknown) {
  return (
    noAnswer(error) ||
    eitherCause(
      error,
      (cause) => cause instanceof Error && hasCode(cause, broken),
    )
  );
}

// Another address, or the same one a little later, can make the difference.
export function worthAnotherTry(error: unknown) {
  return (
    noAnswer(error) ||
    isInTheWay(error) ||
    eitherCause(error, (cause) => !!networkFailure(cause)) ||
    answerLost(error)
  );
}

// Look whether anything answers before a browser opens on a page that never
// loads. An answer or a failure that says nothing certain is no reason to stop.
export async function lookForHome(
  address: Address,
  probe: ConnectionProbe,
  signal: AbortSignal,
) {
  const look = explaining(probe);
  const result = await look(address, signal).catch((error: unknown) => {
    if (!signal.aborted && worthAnotherTry(error)) throw error;
  });
  if (result === "unavailable") throw editorError("disconnected");
}

// Never echo an arbitrary message, even on an error with a familiar code.
// Fetch can include the request URL in an exception or its cause.
export async function connectionFailure(
  error: unknown,
  address?: Address,
  probe?: ConnectionProbe,
  signal?: AbortSignal,
  fallback = t(
    "Could not connect. Check the Home Assistant address and network.",
  ),
): Promise<string> {
  if (!(error instanceof Error)) return fallback;
  if (error instanceof HomeAssistantUpgrade || error instanceof HomeProblem)
    return error.message;
  const network = networkFailure(error) ?? networkFailure(error.cause);
  if (network) return network;
  const code = errorCode(error);
  switch (code) {
    case "account_changed":
      return t(
        "This workspace uses a different Home Assistant account. Reconnect with the original account or open a separate workspace for this account.",
      );
    case "auth_invalid":
      return address === studioHome
        ? t(
            "Home Assistant rejected the app session. Restart Studio Code Server.",
          )
        : t("Home Assistant rejected this session. Sign in again.");
    case "unauthorized":
      return address === studioHome
        ? t(
            "Studio Code Server lacks permission to use the editor. Check the app’s Home Assistant access.",
          )
        : t(
            "This account lacks permission to use the editor. Sign in with a Home Assistant administrator account.",
          );
    case "unknown_command":
      return t(
        "This Spook installation lacks the requested editor feature. Check for an integration update.",
      );
    case "client_too_old":
      return address === studioHome
        ? t(
            "Update the Studio Code Server app to get a compatible Spook extension, then reconnect.",
          )
        : editorError(code).message;
    case "home_assistant_too_old":
    case "server_too_old":
    case "timeout":
    case "negotiation_required":
    case "vscode_access_nowhere":
    case "vscode_access_home_network":
    case "invalid_response":
    case "error":
      return editorError(code).message;
    case "disconnected":
      if (address === studioHome)
        return t(
          "Studio Code Server lost its connection to Home Assistant. Check that Home Assistant is running.",
        );
      if (!address || signal?.aborted) return unavailable();
      if (!probe)
        return t(
          "Could not connect to Home Assistant. Check that the address opens in your browser and allows WebSocket connections.",
        );
      try {
        const result = await explaining(probe)(address, signal);
        if (result === "refused")
          return t(
            "The server refused the WebSocket upgrade. Check that the Home Assistant address and reverse proxy support /api/websocket.",
          );
        if (result === "unavailable") return unavailable();
        return editorError("disconnected").message;
      } catch (cause) {
        if (cause instanceof HomeProblem) return cause.message;
        return networkFailure(cause) ?? fallback;
      }
    default:
      return fallback;
  }
}
