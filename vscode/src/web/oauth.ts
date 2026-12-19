import { SignInProblem } from "./problem.ts";

// Home Assistant sign-in with IndieAuth and PKCE (S256). Protocol only: this
// file knows nothing about the editor, so it runs in a test without one.

export type Tokens = { accessToken: string; refreshToken: string };

export type Random = Pick<Crypto, "getRandomValues" | "subtle">;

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
export function randomToken(crypto: Random, size = 32) {
  return base64url(crypto.getRandomValues(new Uint8Array(size)));
}

export async function challengeFor(crypto: Random, verifier: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );

  return base64url(new Uint8Array(digest));
}

export function authorizeUrl(
  home: string,
  request: {
    clientId: string;
    redirectUri: string;
    state: string;
    challenge: string;
  },
) {
  const url = new URL("auth/authorize", home);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: request.clientId,
    redirect_uri: request.redirectUri,
    state: request.state,
    code_challenge_method: "S256",
    code_challenge: request.challenge,
  }).toString();

  return url.href;
}

function sameText(a: string, b: string) {
  if (a.length !== b.length) return false;

  let difference = 0;
  for (let index = 0; index < a.length; index++) {
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }

  return difference === 0;
}

export type CallbackResult = { code: string } | { error: string };

// Reads what came back from the browser. Returns nothing when the callback is
// not an answer to this sign-in, so a stray or forged link can neither finish
// nor cancel it.
export function parseCallback(
  query: string,
  state: string,
): CallbackResult | undefined {
  const params = new URLSearchParams(query);

  const received = params.getAll("state");
  if (received.length !== 1 || !sameText(received[0], state)) return;

  if (params.has("error")) return { error: params.get("error") ?? "" };

  const codes = params.getAll("code");
  if (codes.length !== 1 || !codes[0]) return { error: "invalid_response" };

  return { code: codes[0] };
}

async function post(
  home: string,
  path: string,
  fields: Record<string, string>,
  { fetch: send = fetch, signal }: Options,
) {
  const timeout = AbortSignal.timeout(15000);
  let response: Response;

  try {
    response = await send(new URL(path, home), {
      method: "POST",
      body: new URLSearchParams(fields),
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch {
    if (signal?.aborted) throw signal.reason;

    // A browser reports CORS, mixed content and network errors all the same.
    throw new SignInProblem(
      "unreachable",
      "The browser could not read the answer from Home Assistant. A proxy in front of it may block requests from other websites to /auth/token.",
    );
  }

  let data: Record<string, unknown> = {};
  try {
    const parsed: unknown = await response.json();
    if (parsed && typeof parsed === "object") {
      data = parsed as Record<string, unknown>;
    }
  } catch {
    // Not JSON, handled below like any other refusal.
  }

  return { status: response.status, ok: response.ok, data };
}

const refused = () =>
  new SignInProblem("rejected", "Home Assistant did not accept the sign-in.");

const unavailable = () =>
  new SignInProblem(
    "unavailable",
    "Home Assistant is not available right now.",
  );

export async function exchangeCode(
  home: string,
  grant: {
    clientId: string;
    redirectUri: string;
    code: string;
    verifier: string;
  },
  options: Options = {},
): Promise<Tokens> {
  const { status, ok, data } = await post(
    home,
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
  home: string,
  session: { clientId: string; refreshToken: string },
  options: Options = {},
) {
  const { status, ok, data } = await post(
    home,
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
  home: string,
  refreshToken: string,
  options: Options = {},
) {
  const { ok } = await post(
    home,
    "auth/revoke",
    { token: refreshToken },
    options,
  );
  if (!ok) throw refused();
}
