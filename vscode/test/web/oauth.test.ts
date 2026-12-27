import assert from "node:assert/strict";
import test from "node:test";

import type { Address } from "../../src/connection/home.ts";
import {
  authorizeUrl,
  parseCallback,
} from "../../src/connection/oauth-callback.ts";
import {
  challengeFor,
  exchangeCode,
  randomToken,
  refreshAccessToken,
  revokeToken,
} from "../../src/web/oauth.ts";

const home = "https://home.example/prefix/" as Address;
const grant = {
  clientId: "https://vscode.dev/",
  redirectUri:
    "https://vscode.dev/callback?vscode-reqid=1&vscode-scheme=vscode",
  code: "one",
  verifier: "verifier",
};

function answer(body: unknown, status = 200) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
  });
}

function recorder(response: () => Response | Promise<Response>) {
  const requests: {
    url: string;
    fields: URLSearchParams;
    init: RequestInit;
  }[] = [];
  const send = (async (url: URL, init: RequestInit) => {
    requests.push({
      url: String(url),
      fields: new URLSearchParams(String(init.body)),
      init,
    });

    return response();
  }) as unknown as typeof fetch;

  return { requests, send };
}

test("make random tokens PKCE can use", () => {
  const a = randomToken(globalThis.crypto);
  const b = randomToken(globalThis.crypto);

  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a, b);
});

test("derive the S256 challenge of RFC 7636", async () => {
  assert.equal(
    await challengeFor(
      globalThis.crypto,
      "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
    ),
    "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  );
});

test("keep the callback address whole inside the authorize url", () => {
  const url = new URL(
    authorizeUrl(home, {
      clientId: grant.clientId,
      redirectUri: grant.redirectUri,
      state: "s",
      challenge: "c",
    }),
  );

  assert.equal(
    url.origin + url.pathname,
    "https://home.example/prefix/auth/authorize",
  );
  assert.equal(url.searchParams.get("redirect_uri"), grant.redirectUri);
  assert.equal(url.searchParams.get("client_id"), grant.clientId);
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.has("vscode-scheme"), false);
});

test("only read a callback that answers this sign-in", () => {
  assert.deepEqual(parseCallback("code=abc&state=right", "right"), {
    code: "abc",
  });
  assert.equal(parseCallback("code=abc&state=wrong", "right"), undefined);
  assert.equal(parseCallback("code=abc", "right"), undefined);
  assert.equal(
    parseCallback("code=abc&state=right&state=right", "right"),
    undefined,
  );
  assert.equal(parseCallback("code=abc&state=righ", "right"), undefined);
  assert.equal(
    parseCallback("error=access_denied&state=wrong", "right"),
    undefined,
  );
});

test("report a refusal or a broken answer that carries the right state", () => {
  assert.deepEqual(parseCallback("error=access_denied&state=right", "right"), {
    error: "access_denied",
  });
  assert.deepEqual(parseCallback("state=right", "right"), {
    error: "invalid_response",
  });
  assert.deepEqual(parseCallback("code=a&code=b&state=right", "right"), {
    error: "invalid_response",
  });
});

test("exchange a code with the verifier and without credentials", async () => {
  const { requests, send } = recorder(() =>
    answer({ access_token: "access", refresh_token: "refresh" }),
  );

  assert.deepEqual(await exchangeCode(home, grant, { fetch: send }), {
    accessToken: "access",
    refreshToken: "refresh",
  });
  assert.equal(requests[0].url, "https://home.example/prefix/auth/token");
  assert.equal(requests[0].init.method, "POST");
  assert.equal(requests[0].init.credentials, "omit");
  assert.equal(requests[0].init.redirect, "error");
  assert.deepEqual(Object.fromEntries(requests[0].fields), {
    grant_type: "authorization_code",
    code: "one",
    client_id: grant.clientId,
    redirect_uri: grant.redirectUri,
    code_verifier: "verifier",
  });
});

test("tell a blocked request from a refusal", async () => {
  const blocked = recorder(() => {
    throw new TypeError("Failed to fetch");
  });
  await assert.rejects(exchangeCode(home, grant, { fetch: blocked.send }), {
    code: "unreachable",
  });

  await assert.rejects(
    exchangeCode(home, grant, { fetch: recorder(() => answer({}, 503)).send }),
    { code: "unavailable" },
  );
  for (const response of [
    () => answer({ error: "invalid_request" }, 400),
    () => answer({ access_token: "access" }),
    () => answer("<html>login</html>"),
  ]) {
    await assert.rejects(
      exchangeCode(home, grant, { fetch: recorder(response).send }),
      { code: "rejected" },
    );
  }
});

test("stop when the person cancels", async () => {
  const abort = new AbortController();
  const reason = new Error("cancelled");
  const { send } = recorder(() => {
    abort.abort(reason);
    throw new TypeError("aborted");
  });

  await assert.rejects(
    exchangeCode(home, grant, { fetch: send, signal: abort.signal }),
    (error) => error === reason,
  );
});

test("refresh, and notice a token that is gone", async () => {
  const good = recorder(() => answer({ access_token: "fresh" }));
  const session = { clientId: grant.clientId, refreshToken: "refresh" };

  assert.equal(
    await refreshAccessToken(home, session, { fetch: good.send }),
    "fresh",
  );
  assert.equal(good.requests[0].fields.get("grant_type"), "refresh_token");
  assert.equal(good.requests[0].fields.get("refresh_token"), "refresh");

  const gone = recorder(() => answer({ error: "invalid_grant" }, 400));
  assert.equal(
    await refreshAccessToken(home, session, { fetch: gone.send }),
    undefined,
  );

  await assert.rejects(
    refreshAccessToken(home, session, {
      fetch: recorder(() => answer({}, 502)).send,
    }),
    { code: "unavailable" },
  );
});

test("revoke a refresh token", async () => {
  const { requests, send } = recorder(() => answer("", 200));
  await revokeToken(home, "refresh", { fetch: send });

  assert.equal(requests[0].url, "https://home.example/prefix/auth/revoke");
  assert.equal(requests[0].fields.get("token"), "refresh");
});

test("a dropped OAuth response stream is unreachable", async () => {
  const { send } = recorder(
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new TypeError("disconnected"));
          },
        }),
      ),
  );
  await assert.rejects(exchangeCode(home, grant, { fetch: send }), {
    code: "unreachable",
  });
});
