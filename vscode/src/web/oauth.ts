import type { Address } from "../connection/home.ts";
import { t } from "../i18n.ts";
import { timely } from "../pause.ts";
import { readMapping } from "../protocol/values.ts";
import { SignInProblem } from "./problem.ts";

// Home Assistant sign-in with IndieAuth and PKCE (S256). Protocol only: this
// file knows nothing about the editor, so it runs in a test without one.

type Tokens = { accessToken: string; refreshToken: string };

type Random = Pick<Crypto, "getRandomValues" | "subtle">;

type Options = { fetch?: typeof fetch; signal?: AbortSignal };

function base64url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);

  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

// 32 random bytes: 43 characters, the shortest verifier PKCE allows.
export function randomToken(crypto: Random) {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function challengeFor(crypto: Random, verifier: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );

  return base64url(new Uint8Array(digest));
}

async function post(
  address: Address,
  path: string,
  fields: Record<string, string>,
  { fetch: send = fetch, signal }: Options,
) {
  let response: Response;
  let body: string;

  try {
    response = await send(new URL(path, address), {
      method: "POST",
      body: new URLSearchParams(fields),
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      signal: timely(signal, 15_000),
    });
    body = await response.text();
  } catch {
    if (signal?.aborted) throw signal.reason;

    // A browser reports CORS, mixed content and network errors all the same.
    throw new SignInProblem(
      "unreachable",
      t(
        "The browser could not read the answer from Home Assistant. A proxy in front of it may block requests from other websites to /auth/token.",
      ),
    );
  }

  // Without anything it can read, this counts as any other refusal.
  const data = readMapping(body) ?? {};
  return { status: response.status, ok: response.ok, data };
}

const refused = () =>
  new SignInProblem(
    "rejected",
    t("Home Assistant did not accept the sign-in."),
  );

const unavailable = () =>
  new SignInProblem(
    "unavailable",
    t("Home Assistant is not available right now."),
  );

export async function exchangeCode(
  address: Address,
  grant: {
    clientId: string;
    redirectUri: string;
    code: string;
    verifier: string;
  },
  options: Options,
): Promise<Tokens> {
  const { status, ok, data } = await post(
    address,
    "auth/token",
    {
      grant_type: "authorization_code",
      code: grant.code,
      client_id: grant.clientId,
      redirect_uri: grant.redirectUri,
      code_verifier: grant.verifier,
    },
    options,
  );

  if (status >= 500) throw unavailable();

  const { access_token: accessToken, refresh_token: refreshToken } = data;
  if (
    !ok ||
    typeof accessToken !== "string" ||
    !accessToken ||
    typeof refreshToken !== "string" ||
    !refreshToken
  ) {
    throw refused();
  }

  return { accessToken, refreshToken };
}

// Returns nothing when Home Assistant no longer knows the refresh token.
export async function refreshAccessToken(
  address: Address,
  session: { clientId: string; refreshToken: string },
  options: Options,
) {
  const { status, ok, data } = await post(
    address,
    "auth/token",
    {
      grant_type: "refresh_token",
      client_id: session.clientId,
      refresh_token: session.refreshToken,
    },
    options,
  );

  if (status === 400 && data.error === "invalid_grant") return;
  if (status >= 500) throw unavailable();
  if (!ok || typeof data.access_token !== "string" || !data.access_token) {
    throw refused();
  }

  return data.access_token;
}

export async function revokeToken(
  address: Address,
  refreshToken: string,
  options: Options = {},
) {
  const { ok } = await post(
    address,
    "auth/revoke",
    { token: refreshToken },
    options,
  );
  if (!ok) throw refused();
}
