import { type Address, homeURL } from "../../src/connection/home.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import {
  authorize,
  refresh,
  refreshSaved,
  revoke,
} from "../../src/desktop/oauth.ts";

test("keep the login and token endpoints on the selected home", () => {
  assert.equal(
    homeURL("https://home.example/prefix"),
    "https://home.example/prefix/",
  );
  assert.throws(() => homeURL("http://home.example"));
  assert.throws(() => homeURL("https://user:password@home.example"));
});

test("use a one-time loopback callback, PKCE, refresh and revocation", async (t) => {
  const requests: { path: string; fields: URLSearchParams }[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    requests.push({ path: req.url!, fields: new URLSearchParams(body) });
    res.end(
      JSON.stringify({ access_token: "access", refresh_token: "refresh" }),
    );
  });
  t.after(() => server.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const home = homeURL("http://127.0.0.1:" + address.port + "/home/");
  let callback = "",
    challenge = "";
  const result = await authorize(
    home,
    async (url) => {
      const login = new URL(url);
      assert.equal(login.origin + login.pathname, home + "auth/authorize");
      assert.equal(login.searchParams.get("code_challenge_method"), "S256");
      challenge = login.searchParams.get("code_challenge")!;
      callback = login.searchParams.get("redirect_uri")!;
      assert.equal(new URL(callback).hostname, "127.0.0.1");
      assert.equal(
        login.searchParams.get("client_id"),
        new URL(callback).origin + "/",
      );
      const invalid = await fetch(callback + "?state=wrong&code=bad");
      assert.equal(invalid.status, 400);
      assert.equal(requests.length, 0);
      const state = login.searchParams.get("state");
      for (const suffix of ["&state=other", "?extra"]) {
        const ambiguous = await fetch(
          callback + "?code=bad&state=" + state + suffix,
        );
        assert.equal(ambiguous.status, 400);
        assert.equal(requests.length, 0);
      }
      const valid = await fetch(
        callback + "?code=one&state=" + login.searchParams.get("state"),
      );
      assert.equal(valid.status, 200);
      return true;
    },
    AbortSignal.timeout(5000),
  );
  assert.equal(result.accessToken, "access");
  const form = requests[0].fields;
  assert.equal(requests[0].path, "/home/auth/token");
  assert.equal(form.get("code"), "one");
  assert.equal(
    createHash("sha256").update(form.get("code_verifier")!).digest("base64url"),
    challenge,
  );
  await assert.rejects(fetch(callback));
  assert.equal(await refresh(home, result.session), "access");
  assert.equal(requests[1].fields.get("client_id"), result.session.clientId);
  assert.equal(requests[1].fields.get("refresh_token"), "refresh");
  await revoke(home, result.session);
  assert.equal(requests[2].path, "/home/auth/revoke");
  assert.equal(requests[2].fields.get("token"), "refresh");
});

test("reject repeated authorization codes before token exchange", async (t) => {
  const send = fetch;
  const exchange = t.mock.method(globalThis, "fetch", async () =>
    assert.fail("unexpected token exchange"),
  );
  await assert.rejects(
    authorize(
      "https://home.example/" as Address,
      async (url) => {
        const params = new URL(url).searchParams;
        const callback = new URL(params.get("redirect_uri")!);
        callback.searchParams.set("state", params.get("state")!);
        callback.searchParams.append("code", "first");
        callback.searchParams.append("code", "second");
        await send(callback);
        return true;
      },
      AbortSignal.timeout(5000),
    ),
    /Sign-in denied/,
  );
  assert.equal(exchange.mock.callCount(), 0);
});

test("cancelled browser sign-in stops listening", async () => {
  const abort = new AbortController();
  let callback = "";
  await assert.rejects(
    authorize(
      "https://example.org" as Address,
      async (url) => {
        callback = new URL(url).searchParams.get("redirect_uri")!;
        abort.abort();
        return true;
      },
      abort.signal,
    ),
    { name: "AbortError" },
  );
  assert.ok(callback);
  await assert.rejects(fetch(callback));
});

test("only a rejected current saved session prompts for reauthentication", async (t) => {
  const home = homeURL("https://home.example/");
  const session = {
    home,
    name: "Kitchen",
    clientId: "client",
    refreshToken: "original",
  };
  const signal = new AbortController().signal;
  const rejected = () =>
    Response.json({ error: "invalid_grant" }, { status: 400 });
  const request = t.mock.method(globalThis, "fetch", async () => rejected());
  const saved = {
    async get() {
      return session;
    },
  };
  assert.equal(
    await refreshSaved(
      {
        async get() {
          return undefined;
        },
      },
      home,
      home,
      signal,
    ),
    undefined,
  );
  assert.equal(
    await refreshSaved(saved, home, home, AbortSignal.abort()),
    undefined,
  );
  assert.equal(request.mock.callCount(), 0);
  await assert.rejects(refreshSaved(saved, home, home, signal), {
    code: "auth_invalid",
  });
  assert.equal(await refresh(home, session, signal), undefined);
  request.mock.mockImplementation(async () =>
    Response.json({}, { status: 503 }),
  );
  await assert.rejects(refreshSaved(saved, home, home, signal), {
    code: "disconnected",
  });
  request.mock.mockImplementation(async () =>
    Response.json({ access_token: "fresh" }),
  );
  let verified = false;
  assert.equal(
    await refreshSaved(saved, home, home, signal, (login) => {
      verified = login === session;
    }),
    "fresh",
  );
  assert.ok(verified);
});

test("late background refresh replies never apply to a replacement session", async (t) => {
  const home = homeURL("https://home.example/");
  const original = {
    home,
    name: "Kitchen",
    clientId: "client",
    refreshToken: "original",
  };
  const replacement = { ...original, name: "New home", refreshToken: "new" };
  let saved = original;
  let reply = Response.json({ error: "invalid_grant" }, { status: 400 });
  t.mock.method(globalThis, "fetch", async () => {
    saved = replacement;
    return reply;
  });
  const homes = {
    async get() {
      return saved;
    },
  };
  const signal = new AbortController().signal;
  assert.equal(
    await refreshSaved(homes, home, home, signal, () =>
      assert.fail("stale login"),
    ),
    undefined,
  );
  assert.deepEqual(saved, replacement);
  saved = original;
  reply = Response.json({ access_token: "stale" });
  assert.equal(
    await refreshSaved(homes, home, home, signal, () =>
      assert.fail("stale login"),
    ),
    undefined,
  );
  assert.deepEqual(saved, replacement);
});

test("network and host unreachable both allow startup retries", async (t) => {
  let code = "ENETUNREACH";
  t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError("fetch failed", {
      cause: Object.assign(new Error(), { code }),
    });
  });
  for (code of ["ENETUNREACH", "EHOSTUNREACH"])
    await assert.rejects(
      refresh("https://home.example/" as Address, {
        clientId: "client",
        refreshToken: "token",
      }),
      { code: "disconnected" },
    );
});
