import { homeURL } from "../../src/connection/home.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { authorize, refresh, revoke } from "../../src/desktop/oauth.ts";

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
  const home = "http://127.0.0.1:" + address.port + "/home/";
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

test("cancelled browser sign-in stops listening", async () => {
  const abort = new AbortController();
  let callback = "";
  await assert.rejects(
    authorize(
      "https://example.org",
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
