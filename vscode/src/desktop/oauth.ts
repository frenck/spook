import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

import { networkMayPass } from "../connection/diagnosis.ts";
import type { Address } from "../connection/home.ts";
import { authorizeUrl, parseCallback } from "../connection/oauth-callback.ts";
import { t } from "../i18n.ts";
import { timely } from "../pause.ts";
import { AuthenticationError } from "../protocol/handshake.ts";
import { CodedError, mapping } from "../protocol/values.ts";
import { addressesOf, type Homes, type SavedHome } from "./homes.ts";
import { callbackPage, type CallbackResult } from "./oauth-page.ts";
import { prove } from "./proof.ts";

export type Session = {
  clientId: string;
  refreshToken: string;
  // Spook in this home can prove that it is the home this belongs to.
  proves?: boolean;
  // Addresses that never proved yet that they know this sign-in.
  unproven?: Address[];
};

const requestTime = 15_000;

function post(
  address: Address,
  path: string,
  fields: Record<string, string>,
  signal?: AbortSignal,
) {
  return fetch(new URL(path, address), {
    method: "POST",
    body: new URLSearchParams(fields),
    redirect: "error",
    signal: timely(signal, requestTime),
  });
}

// The one door a saved sign-in leaves through. HTTPS says that this is the
// address the person meant, and not that it is their home. So an address that
// is new has to prove that once, whatever it uses.
async function mayHave(
  address: Address,
  { refreshToken, proves, unproven }: Session,
  signal?: AbortSignal,
) {
  if (
    unproven?.includes(address) ||
    (proves && new URL(address).protocol === "http:")
  )
    await prove(address, refreshToken, timely(signal, requestTime));
}

async function exchange(
  address: Address,
  fields: Record<string, string>,
  signal?: AbortSignal,
) {
  const response = await post(address, "auth/token", fields, signal);
  if (response.status >= 500)
    throw new CodedError("disconnected", t("Home Assistant unavailable"));
  const answer: unknown = await response.json();
  const data = mapping(answer) ? answer : {};
  if (response.status === 400 && data.error === "invalid_grant") return;
  if (
    !response.ok ||
    typeof data.access_token !== "string" ||
    !data.access_token
  ) {
    throw new Error(t("Token exchange failed"));
  }
  return {
    accessToken: data.access_token,
    lifetime: data.expires_in,
    refreshToken: data.refresh_token,
  };
}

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
  return ask().catch((error: unknown) => {
    if (error instanceof TypeError && networkMayPass(error.cause))
      throw new CodedError("disconnected", t("Home Assistant unavailable"), {
        cause: error.cause,
      });
    throw error;
  });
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
// Another window can change all of it in the meantime. Without a token, this
// sign-in or this address is not of the home any more.
export async function refreshSaved(
  homes: Pick<Homes, "get">,
  { home, refreshToken }: Pick<SavedHome, "home" | "refreshToken">,
  address: Address,
  signal: AbortSignal,
) {
  async function current() {
    const saved = await homes.get(home);
    if (
      !signal.aborted &&
      saved?.refreshToken === refreshToken &&
      addressesOf(saved).includes(address)
    )
      return saved;
  }

  const saved = await current();
  if (!saved) return;
  const token = await refresh(address, saved, signal);
  if (!(await current())) return;
  if (!token)
    throw new AuthenticationError(
      t("Home Assistant rejected the saved session."),
    );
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
    const login = authorizeUrl(address, {
      clientId,
      redirectUri: redirect,
      state,
      challenge: createHash("sha256").update(verifier).digest("base64url"),
    });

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
      open(login).then((ok) => {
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
