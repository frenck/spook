import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { homeURL } from "../connection/home.ts";
import { AuthenticationError } from "../protocol/handshake.ts";
import type { Homes } from "./homes.ts";

export type Session = { clientId: string; refreshToken: string };

async function post(
  home: string,
  path: string,
  fields: Record<string, string>,
  signal?: AbortSignal,
) {
  return fetch(new URL(path, homeURL(home)), {
    method: "POST",
    body: new URLSearchParams(fields),
    redirect: "error",
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
      : AbortSignal.timeout(15000),
  });
}

async function exchange(
  home: string,
  fields: Record<string, string>,
  signal?: AbortSignal,
) {
  const response = await post(home, "auth/token", fields, signal);
  if (response.status >= 500)
    throw Object.assign(new Error("Home Assistant unavailable"), {
      code: "disconnected",
    });
  const data = await response.json();
  if (response.status === 400 && data.error === "invalid_grant") return;
  if (
    !response.ok ||
    typeof data.access_token !== "string" ||
    !data.access_token
  ) {
    throw new Error("Token exchange failed");
  }
  return {
    accessToken: data.access_token as string,
    refreshToken: data.refresh_token as unknown,
  };
}

const transient = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);

export async function refresh(
  home: string,
  session: Session,
  signal?: AbortSignal,
) {
  const tokens = await exchange(
    home,
    {
      grant_type: "refresh_token",
      client_id: session.clientId,
      refresh_token: session.refreshToken,
    },
    signal,
  ).catch((error: unknown) => {
    if (
      error instanceof TypeError &&
      error.cause instanceof Error &&
      "code" in error.cause &&
      transient.has(String(error.cause.code))
    )
      throw Object.assign(
        new Error("Home Assistant unavailable", { cause: error.cause }),
        {
          code: "disconnected",
        },
      );
    throw error;
  });
  return tokens?.accessToken;
}

// Background reconnect must leave credentials and display names intact.
// Interactive sign-in handles invalid_grant by starting browser authorization.
export async function refreshSaved(
  homes: Pick<Homes, "get">,
  home: string,
  signal: AbortSignal,
  verified?: (session: Session) => void,
) {
  const saved = await homes.get(home);
  if (!saved || signal.aborted) return;
  const token = await refresh(home, saved, signal);
  if (signal.aborted) return;
  const current = await homes.get(home);
  if (signal.aborted || current?.refreshToken !== saved.refreshToken) return;
  if (!token)
    throw new AuthenticationError("Home Assistant rejected the saved session.");
  verified?.(saved);
  return token;
}

export async function revoke(home: string, session: Session) {
  const response = await post(home, "auth/revoke", {
    token: session.refreshToken,
  });
  if (!response.ok) throw new Error("Revocation failed");
}

export async function authorize(
  home: string,
  open: (url: string) => PromiseLike<boolean>,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const login = new URL("auth/authorize", homeURL(home));
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const server = createServer();
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening", { signal });
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing callback port");
    const host = "127.0.0.1:" + address.port;
    const clientId = "http://" + host + "/";
    const redirect = clientId + "callback";
    login.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirect,
      state,
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    }).toString();

    const code = await new Promise<string>((resolve, reject) => {
      signal.throwIfAborted();
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      });
      server.on("request", (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        const query = new URLSearchParams(req.url?.split("?")[1]);
        if (
          req.method !== "GET" ||
          req.headers.host !== host ||
          !req.url?.startsWith("/callback?") ||
          query.get("state") !== state
        ) {
          res.writeHead(400).end("Invalid callback.");
          return;
        }
        const value = query.get("code");
        if (!value || query.has("error")) {
          res.writeHead(400).end("Sign-in cancelled. Return to VS Code.");
          reject(new Error("Sign-in denied"));
          return;
        }
        res.end(
          "Return to VS Code to finish signing in. You can close this tab.",
        );
        resolve(value);
      });
      open(login.href).then((ok) => {
        if (!ok) reject(new Error("Browser did not open"));
      }, reject);
    });
    signal.throwIfAborted();
    const tokens = await exchange(
      home,
      {
        grant_type: "authorization_code",
        code,
        client_id: clientId,
        redirect_uri: redirect,
        code_verifier: verifier,
      },
      signal,
    );
    if (
      !tokens ||
      typeof tokens.refreshToken !== "string" ||
      !tokens.refreshToken
    )
      throw new Error("Missing refresh token");
    return {
      accessToken: tokens.accessToken,
      session: { clientId, refreshToken: tokens.refreshToken },
    };
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
