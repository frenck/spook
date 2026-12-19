import { SetupRequired, diagnoseSetup } from "../../src/protocol/setup.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { Reconnect, resumable } from "../../src/connection/reconnect.ts";
import { Session, type Remote } from "../../src/connection/session.ts";
import { editorError } from "../../src/protocol/client.ts";

const remote = {
  home: "https://one.example/",
  client: { close() {} },
} as Remote;
test("only HTTPS and loopback homes can reconnect without a network confirmation", () => {
  assert.equal(resumable(remote.home), remote.home);
  assert.equal(resumable("http://127.0.0.1:8123"), "http://127.0.0.1:8123/");
  for (const address of [
    undefined,
    "http://one.local/",
    "http://192.168.1.1",
    "https://me:pass@home",
    "bad",
  ])
    assert.equal(resumable(address), undefined);
});

test("bounded reconnect backoff includes short-lived connections", async () => {
  const waits: number[] = [];
  const retry = new Reconnect(async (ms) => {
    waits.push(ms);
  });
  let calls = 0;
  const attempt = async () => {
    calls++;
    if (calls === 3) return remote;
    throw editorError("disconnected");
  };
  assert.equal(await retry.run(true, attempt), remote);
  assert.deepEqual(waits, [2000, 4000]);
  assert.equal(await retry.run(false, attempt), undefined);
  assert.equal(calls, 6);
  assert.deepEqual(waits, [2000, 4000, 1000, 2000, 4000]);
});
test("do not retry expired credentials, setup, permissions or invalid responses", async () => {
  for (const reason of [
    "unauthorized",
    "invalid_response",
    "unknown_command",
    "negotiation_required",
    undefined,
  ]) {
    const retry = new Reconnect(async () => {
      throw new Error("unexpected retry");
    });
    assert.equal(
      await retry.run(true, async () => {
        if (reason) throw editorError(reason);
        return undefined;
      }),
      undefined,
    );
  }
});
test("explicit disconnect cancels a scheduled retry", async () => {
  const retry = new Reconnect();
  let calls = 0;
  const result = retry.run(false, async () => {
    calls++;
    return remote;
  });
  retry.cancel();
  await result;
  assert.equal(calls, 0);
});
test("cancelled handshakes cannot supersede a manual selection", async () => {
  const session = new Session(() => {});
  const retry = new Reconnect();
  let closed = false;
  const reconnect = retry.run(true, (signal) =>
    session.switchTo(
      async () =>
        ({
          ...remote,
          client: {
            close() {
              closed = true;
            },
          },
        }) as Remote,
      signal,
    ),
  );
  retry.cancel();
  await session.switchTo(async () => remote);
  await reconnect;
  assert.equal(closed, true);
  assert.equal(session.current, remote);
});
test("only unexpected network failures trigger reconnection", async () => {
  const drops: string[] = [];
  const session = new Session(
    () => {},
    (home) => drops.push(home),
  );
  let drop: (reason?: string) => void = () => {};
  for (const reason of [
    "closed",
    "unauthorized",
    "invalid_response",
    "disconnected",
    "timeout",
  ]) {
    await session.switchTo(async (closed) => {
      drop = closed;
      return remote;
    });
    drop(reason);
  }
  assert.deepEqual(drops, [remote.home, remote.home]);
});

test("resume during integration startup but stop for disabled or failed entries", async () => {
  for (const [state, disabled_by, expected] of [
    ["not_loaded", null, 2],
    ["setup_in_progress", null, 2],
    ["setup_error", null, 1],
    ["not_loaded", "user", 1],
  ] as const) {
    const reconnect = new Reconnect(async () => {});
    let attempts = 0;
    await reconnect.run(false, async () => {
      if (++attempts === 2) return remote;
      await diagnoseSetup(
        async <T>(type: string) =>
          ({
            "auth/current_user": { is_admin: true },
            "manifest/get": { domain: "spook" },
            "config_entries/get": [{ domain: "spook", state, disabled_by }],
          })[type] as T,
      );
      assert.fail();
    });
    assert.equal(attempts, expected);
  }
  const retry = new Reconnect(async () => assert.fail());
  await retry.run(true, async () => {
    throw new SetupRequired("missing");
  });
});
