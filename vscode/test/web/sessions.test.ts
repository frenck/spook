import assert from "node:assert/strict";
import test from "node:test";
import { WebSessions } from "../../src/web/sessions.ts";

const home = "https://home.example/";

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
  assert.deepEqual(sessions.homes(), [home]);

  sessions.discard(home, "second");
  assert.deepEqual(revoked, ["first"]);
  sessions.dispose();
  assert.ok(signals[2].aborted);
  assert.equal(await third, undefined);
  assert.deepEqual(revoked, ["first", "second"]);
  assert.deepEqual(sessions.homes(), []);
});
