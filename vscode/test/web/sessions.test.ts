import assert from "node:assert/strict";
import test from "node:test";

import { WebSessions } from "../../src/web/sessions.ts";

const home = "https://home.example/";
const addresses = (sessions: WebSessions) =>
  sessions.homes().map(({ home }) => home);

test("replacing or removing a session aborts only its outstanding refreshes", async (t) => {
  const signals: AbortSignal[] = [];
  const revoked: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    const token = new URLSearchParams(String(init.body)).get("token");
    if (token) {
      revoked.push(token);
      return Response.json({});
    }
    const signal = init.signal!;
    signals.push(signal);
    return new Promise<Response>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
    });
  });
  const sessions = new WebSessions();
  sessions.remember(home, { clientId: "editor", refreshToken: "first" });
  const first = sessions.refresh(home);
  sessions.remember(home, { clientId: "editor", refreshToken: "second" });
  assert.ok(signals[0].aborted);
  assert.equal(await first, undefined);

  const controller = new AbortController();
  const second = sessions.refresh(home, controller.signal);
  const third = sessions.refresh(home);
  controller.abort();
  assert.ok(signals[1].aborted);
  assert.ok(!signals[2].aborted);
  assert.equal(await second, undefined);
  assert.deepEqual(addresses(sessions), [home]);

  sessions.discard(home, "second");
  assert.deepEqual(revoked, ["first"]);
  sessions.dispose();
  assert.ok(signals[2].aborted);
  assert.equal(await third, undefined);
  assert.deepEqual(revoked, ["first", "second"]);
  assert.deepEqual(addresses(sessions), []);
});

test("resume reports a rejected refresh token and drops the remembered session", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "invalid_grant" }, { status: 400 }),
  );
  const sessions = new WebSessions();
  sessions.remember(home, { clientId: "editor", refreshToken: "gone" });
  const lifetime = sessions.signal(home)!;

  await assert.rejects(sessions.resume(home, new AbortController().signal), {
    code: "auth_invalid",
  });
  assert.ok(lifetime.aborted);
  assert.deepEqual(addresses(sessions), []);
});

test("resume is silent when no session is remembered", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({}),
  );
  const sessions = new WebSessions();

  const resumed = await sessions.resume(home, new AbortController().signal);
  assert.equal(resumed, undefined);
  assert.equal(fetch.mock.callCount(), 0);
});

test("resume is silent when the caller cancels and keeps the session", async (t) => {
  const signals: AbortSignal[] = [];
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    const signal = init.signal!;
    signals.push(signal);
    return new Promise<Response>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
    });
  });
  const sessions = new WebSessions();
  sessions.remember(home, { clientId: "editor", refreshToken: "live" });
  const controller = new AbortController();

  const resumed = sessions.resume(home, controller.signal);
  controller.abort();
  assert.equal(await resumed, undefined);
  assert.ok(signals[0].aborted);
  assert.deepEqual(addresses(sessions), [home]);
});

test("refresh stays silent when Home Assistant rejects the refresh token", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "invalid_grant" }, { status: 400 }),
  );
  const sessions = new WebSessions();
  sessions.remember(home, { clientId: "editor", refreshToken: "gone" });

  assert.equal(await sessions.refresh(home), undefined);
  assert.deepEqual(addresses(sessions), []);
});

test("repair access is bound to the web login that opened it", async (t) => {
  const sessions = new WebSessions();
  const remote = { home } as import("../../src/connection/session.ts").Remote;
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, options: RequestInit) => {
    calls.push(String(url));
    if (String(url).endsWith("auth/token"))
      return Response.json({ access_token: "fresh" });
    assert.equal(
      new Headers(options.headers).get("authorization"),
      "Bearer fresh",
    );
    return Response.json({ type: "form" });
  });
  sessions.remember(home, { clientId: home, refreshToken: "first" });
  const watch = await sessions.repairWatch(home)!(remote);
  const request = remote.repairRequest!;
  await request(
    undefined,
    { handler: "spook", issue_id: "welcome" },
    new AbortController().signal,
  );
  sessions.remember(home, { clientId: home, refreshToken: "next" });
  await assert.rejects(
    request("a".repeat(32), {}, new AbortController().signal),
  );
  assert.equal(calls.filter((url) => url.includes("repairs/issues")).length, 1);
  watch.dispose();
  assert.equal(remote.repairRequest, undefined);
});
