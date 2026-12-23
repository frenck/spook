import { parseCallback } from "../connection/oauth-callback.ts";
import { t } from "../i18n.ts";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { homeURL } from "../connection/home.ts";
import { callbackPage, type CallbackResult } from "./oauth-page.ts";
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
    throw Object.assign(new Error(t("Home Assistant unavailable")), {
      code: "disconnected",
    });
  const data = await response.json();
  if (response.status === 400 && data.error === "invalid_grant") return;
  if (
    !response.ok ||
    typeof data.access_token !== "string" ||
    !data.access_token
  ) {
    throw new Error(t("Token exchange failed"));
  }
  return {
    accessToken: data.access_token as string,
    lifetime: data.expires_in as unknown,
    refreshToken: data.refresh_token as unknown,
  };
}

const transient = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "ETIMEDOUT",
  "EHOSTDOWN",
  "EHOSTUNREACH",
  "ENETDOWN",
  "ENETUNREACH",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_SOCKET",
]);

async function refreshGrant(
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
        new Error(t("Home Assistant unavailable"), { cause: error.cause }),
        {
          code: "disconnected",
        },
      );
    throw error;
  });
  return tokens;
}

export async function refresh(
  home: string,
  session: Session,
  signal?: AbortSignal,
) {
  return (await refreshGrant(home, session, signal))?.accessToken;
}

export async function mcpGrant(
  home: string,
  session: Session,
  signal: AbortSignal,
) {
  const started = Date.now();
  const result = await refreshGrant(home, session, signal);
  if (
    !result ||
    typeof result.lifetime !== "number" ||
    !Number.isFinite(result.lifetime) ||
    result.lifetime <= 0 ||
    !/^[a-zA-Z0-9._~-]+$/.test(result.accessToken)
  )
    return;
  return {
    accessToken: result.accessToken,
    expiresAt: started + Math.min(result.lifetime, 1800) * 1000,
  };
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
    throw new AuthenticationError(
      t("Home Assistant rejected the saved session."),
    );
  verified?.(saved);
  return token;
}

export async function revoke(home: string, session: Session) {
  const response = await post(home, "auth/revoke", {
    token: session.refreshToken,
  });
  if (!response.ok) throw new Error(t("Revocation failed"));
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
      throw new Error(t("Missing callback port"));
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
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        // The server stops once this is over, so let the page arrive first.
        function answer(result: CallbackResult, done?: () => void) {
          const { policy, html } = callbackPage(result);
          if (done) res.once("close", done);
          res
            .writeHead(result === "signedIn" ? 200 : 400, {
              "Content-Security-Policy": policy,
            })
            .end(html);
        }
        const prefix = "/callback?";
        const result =
          req.method === "GET" &&
          req.headers.host === host &&
          req.url?.startsWith(prefix)
            ? parseCallback(req.url.slice(prefix.length), state)
            : undefined;
        if (!result) {
          answer("unknown");
          return;
        }
        if ("error" in result) {
          answer("denied", () => reject(new Error(t("Sign-in denied"))));
          return;
        }
        answer("signedIn", () => resolve(result.code));
      });
      open(login.href).then((ok) => {
        if (!ok) reject(new Error(t("Browser did not open")));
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
      throw new Error(t("Missing refresh token"));
    return {
      accessToken: tokens.accessToken,
      session: { clientId, refreshToken: tokens.refreshToken },
    };
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
