import { parseCallback } from "../connection/oauth-callback.ts";
import { t } from "../i18n.ts";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import type { Address } from "../connection/home.ts";
import { callbackPage, type CallbackResult } from "./oauth-page.ts";
import { AuthenticationError } from "../protocol/handshake.ts";
import type { Homes } from "./homes.ts";
import { prove } from "./proof.ts";

export type Session = {
  clientId: string;
  refreshToken: string;
  // Spook in this home can prove that it is the home this belongs to.
  proves?: boolean;
  // Addresses that never proved yet that they know this sign-in.
  unproven?: Address[];
};

async function post(
  address: Address,
  path: string,
  fields: Record<string, string>,
  signal?: AbortSignal,
) {
  return fetch(new URL(path, address), {
    method: "POST",
    body: new URLSearchParams(fields),
    redirect: "error",
    signal: timely(signal),
  });
}

const timely = (signal?: AbortSignal) =>
  signal
    ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
    : AbortSignal.timeout(15000);

// The one door a saved sign-in leaves through. HTTPS says that this is the
// address somebody meant, and not that it is their home. So an address that is
// new has to prove that once, whatever it uses.
async function mayHave(
  address: Address,
  { refreshToken, proves, unproven }: Session,
  signal?: AbortSignal,
) {
  if (
    unproven?.includes(address) ||
    (proves && new URL(address).protocol === "http:")
  )
    await prove(address, refreshToken, timely(signal));
}

async function exchange(
  address: Address,
  fields: Record<string, string>,
  signal?: AbortSignal,
) {
  const response = await post(address, "auth/token", fields, signal);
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
  address: Address,
  session: Session,
  signal?: AbortSignal,
) {
  async function ask() {
    await mayHave(address, session, signal);
    return exchange(
      address,
      {
        grant_type: "refresh_token",
        client_id: session.clientId,
        refresh_token: session.refreshToken,
      },
      signal,
    );
  }
  const tokens = await ask().catch((error: unknown) => {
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
  address: Address,
  session: Session,
  signal?: AbortSignal,
) {
  return (await refreshGrant(address, session, signal))?.accessToken;
}

export async function mcpGrant(
  address: Address,
  session: Session,
  signal: AbortSignal,
) {
  const started = Date.now();
  const result = await refreshGrant(address, session, signal);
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
  address: Address,
  signal: AbortSignal,
  verified?: (session: Session) => void,
) {
  const saved = await homes.get(home);
  if (!saved || signal.aborted) return;
  const token = await refresh(address, saved, signal);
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

export async function revoke(address: Address, session: Session) {
  await mayHave(address, session);
  const response = await post(address, "auth/revoke", {
    token: session.refreshToken,
  });
  if (!response.ok) throw new Error(t("Revocation failed"));
}

export async function authorize(
  address: Address,
  open: (url: string) => PromiseLike<boolean>,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const login = new URL("auth/authorize", address);
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const server = createServer();
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening", { signal });
    const listening = server.address();
    if (!listening || typeof listening === "string")
      throw new Error(t("Missing callback port"));
    const host = "127.0.0.1:" + listening.port;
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
      address,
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
