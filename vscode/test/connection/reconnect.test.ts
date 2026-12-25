import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import {
  connectLinkedHome,
  Reconnect,
  resumable,
} from "../../src/connection/reconnect.ts";
import { type Remote, Session } from "../../src/connection/session.ts";
import { editorError } from "../../src/protocol/client.ts";
import { AuthenticationError } from "../../src/protocol/handshake.ts";
import { diagnoseSetup, SetupRequired } from "../../src/protocol/setup.ts";

const remote = {
  home: "https://one.example/",
  address: "https://one.example/",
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

// A clock that moves on by exactly the pauses that are asked for.
function pauses(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"] });
  const waits: number[] = [];
  const retry = new Reconnect(async (ms) => {
    waits.push(ms / 1000);
    t.mock.timers.tick(ms);
  });
  return { retry, waits };
}

test("keep trying with growing pauses, and say so once the home does not answer", async (t) => {
  const { retry, waits } = pauses(t);
  const unanswered: boolean[] = [];
  let calls = 0;
  const found = await retry.run(
    false,
    async () => {
      if (++calls === 12) return remote;
      throw editorError(calls % 2 ? "disconnected" : "timeout");
    },
    {
      failed: (_, late) => unanswered.push(late),
      stopped: () => assert.fail("gave up"),
    },
  );
  assert.equal(found, remote);
  assert.deepEqual(waits, [1, 2, 4, 8, 16, 30, 60, 60, 60, 60, 60, 60]);
  // The first minute is a normal restart.
  assert.equal(unanswered.indexOf(true), 5);
  assert.equal(unanswered.lastIndexOf(false), 4);
});

test("a home that keeps dropping right after connecting does not cause a storm", async (t) => {
  const { retry, waits } = pauses(t);
  for (let i = 0; i < 8; i++) {
    assert.equal(await retry.run(false, async () => remote), remote);
    t.mock.timers.tick(5000);
  }
  assert.deepEqual(waits, [1, 2, 4, 8, 16, 30, 60, 60]);

  // Once a connection lasts, the next drop is a normal one again.
  t.mock.timers.tick(90_000);
  await retry.run(false, async () => remote);
  assert.equal(waits.at(-1), 1);
});

test("looking at the window tries again at once, but not over and over", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const retry = new Reconnect();
  let calls = 0;
  void retry.run(false, async () => {
    calls++;
    throw editorError("disconnected");
  });
  await settle();
  for (const pause of [1000, 2000, 4000, 8000, 16000, 30000]) {
    t.mock.timers.tick(pause);
    await settle();
  }
  assert.equal(calls, 6);

  t.mock.timers.tick(5000);
  retry.tryNow(2000);
  await settle();
  assert.equal(calls, 7);
  retry.tryNow(2000);
  await settle();
  assert.equal(calls, 7);

  // The pauses start short again, because somebody is waiting now.
  t.mock.timers.tick(2000);
  await settle();
  assert.equal(calls, 8);

  retry.cancel();
  retry.tryNow();
  t.mock.timers.tick(600_000);
  await settle();
  assert.equal(calls, 8);
});

test("looking at the window does not shorten the pauses of a home that keeps dropping", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const retry = new Reconnect();
  let calls = 0;
  const open = async () => {
    calls++;
    return remote;
  };
  for (const pause of [1000, 2000, 4000]) {
    const connected = retry.run(false, open);
    t.mock.timers.tick(pause);
    await connected;
  }
  const connected = retry.run(false, open);
  t.mock.timers.tick(3000);
  retry.tryNow(2000);
  await connected;
  assert.equal(calls, 4);

  void retry.run(false, open);
  t.mock.timers.tick(15_000);
  await settle();
  assert.equal(calls, 4);
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(calls, 5);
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
test("a connection that ends by itself says which home it was, and why", async () => {
  const drops: string[] = [];
  const session = new Session((next, lost) => {
    assert.ok(!next || !lost);
    if (lost) drops.push(lost.remote.home + lost.reason);
  });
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
  void session.disconnect();
  assert.deepEqual(
    drops,
    [
      "closed",
      "unauthorized",
      "invalid_response",
      "disconnected",
      "timeout",
    ].map((reason) => remote.home + reason),
  );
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

test("linked homes retain URL prefixes and use the explicit sign-in flow", async () => {
  const home = "https://one.example/other/";
  const linked = { ...remote, home };
  const calls: unknown[] = [];
  const connection = {
    desktop: true,
    current: remote,
    select: async (requested: { home: string }) => {
      calls.push(requested);
      return linked;
    },
  };
  assert.equal(await connectLinkedHome(remote.home, connection), remote);
  assert.equal(await connectLinkedHome(home, connection), linked);
  assert.deepEqual(calls, [{ home }]);
  assert.equal(
    await connectLinkedHome(home, {
      ...connection,
      select: async () => undefined,
    }),
    undefined,
  );
});

test("a folder never adopts a different sign-in, even while the picker is open", async () => {
  const home = "https://two.example/";
  const connection = {
    desktop: true,
    pending: Promise.resolve(remote),
    select: async () => assert.fail("unexpected sign-in"),
  };
  await assert.rejects(connectLinkedHome(home, connection), /cancel/);
  await assert.rejects(
    connectLinkedHome(home, { ...connection, selectedHome: remote.home }),
    /cancel/,
  );
  assert.equal(
    await connectLinkedHome(remote.home, {
      ...connection,
      selectedHome: remote.home,
    }),
    remote,
  );
  assert.equal(
    await connectLinkedHome(home, { ...connection, selectedHome: home }),
    undefined,
  );
});

test("linked homes respect workspace pinning and the web editor's transport rules", async () => {
  const connection = {
    desktop: false,
    select: async () => assert.fail("unexpected sign-in"),
  };
  await assert.rejects(
    connectLinkedHome("http://one.local/", connection),
    /HTTPS/,
  );
  await assert.rejects(
    connectLinkedHome("https://two.example/", {
      ...connection,
      pinned: remote.home,
    }),
    /different home/,
  );
  for (const address of [
    "bad",
    "https://one.example",
    "https://user:pass@one.example/",
  ])
    await assert.rejects(connectLinkedHome(address, connection));
  const home = "http://one.local/";
  const linked = { ...remote, home };
  assert.equal(
    await connectLinkedHome(home, {
      desktop: true,
      select: async () => linked,
    }),
    linked,
  );
});

test("definitive session, permission and compatibility errors stop retrying", async () => {
  for (const code of [
    "client_too_old",
    "server_too_old",
    "home_assistant_too_old",
    "unauthorized",
    "invalid_response",
    "auth_invalid",
  ]) {
    const retry = new Reconnect(async () => {});
    const failure = Object.assign(new Error("private"), { code });
    let calls = 0;
    const reports: Error[] = [];
    await retry.run(
      true,
      async () => {
        if (++calls === 1) throw editorError("disconnected");
        throw failure;
      },
      { stopped: (error) => void reports.push(error!) },
    );
    assert.deepEqual(reports, [failure], code);
    assert.equal(calls, 2);
  }
});

test("a superseded reconnect cannot warn about an old handshake", async () => {
  const retry = new Reconnect();
  const first = retry.run(
    true,
    async () => {
      throw editorError("client_too_old");
    },
    { stopped: () => assert.fail("stale warning") },
  );
  assert.equal(await retry.run(true, async () => remote), remote);
  await first;
});

function newCandidate() {
  let calls = 0;
  const client = {
    ...remote.client,
    close() {
      calls++;
    },
  };
  return { candidate: { ...remote, client }, closes: () => calls };
}

test("guard refusal closes only the candidate and preserves the previous home", async () => {
  const changes: (Remote | undefined)[] = [];
  const { candidate, closes } = newCandidate();
  const denied = new Error("account changed");
  const session = new Session(
    (next) => changes.push(next),
    async (next, current) => {
      assert.ok(current());
      if (next === candidate) throw denied;
    },
  );
  await session.switchTo(async () => remote);
  await assert.rejects(
    session.switchTo(async () => candidate),
    denied,
  );
  assert.equal(closes(), 1);
  assert.equal(session.current, remote);
  assert.deepEqual(changes, [remote]);
});

test("a superseded handshake never reaches the guard", async () => {
  const guarded: Remote[] = [];
  const session = new Session(
    () => {},
    async (next) => {
      guarded.push(next);
    },
  );
  const { candidate, closes } = newCandidate();
  const first = session.switchTo(async () => candidate);
  const second = session.switchTo(async () => remote);
  await assert.rejects(first, { code: "disconnected" });
  await second;
  assert.equal(closes(), 1);
  assert.deepEqual(guarded, [remote]);
  assert.equal(session.current, remote);
});

for (const reason of ["closed", "aborted", "superseded", "disconnect"]) {
  test("a pending session guard cannot commit after " + reason, async () => {
    const controller = new AbortController();
    const changes: (Remote | undefined)[] = [];
    let release!: () => void;
    let valid!: () => boolean;
    let drop!: (reason?: string) => void;
    const { candidate, closes } = newCandidate();
    const session = new Session(
      (next) => changes.push(next),
      async (next, current) => {
        if (next !== candidate) return;
        valid = current;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      },
    );
    await session.switchTo(async () => remote);
    const pending = session.switchTo(async (onClose) => {
      drop = onClose;
      return candidate;
    }, controller.signal);
    await Promise.resolve();
    assert.ok(valid());
    assert.equal(session.current, remote);
    const other = { ...remote, home: "https://two.example/" };
    if (reason === "closed") drop("disconnected");
    if (reason === "aborted") controller.abort();
    if (reason === "superseded") await session.switchTo(async () => other);
    if (reason === "disconnect") void session.disconnect();
    assert.ok(!valid());
    if (reason !== "aborted") release();
    await assert.rejects(pending, { code: "disconnected" });
    if (reason === "aborted") release();
    assert.equal(closes(), 1);
    assert.ok(!changes.includes(candidate));
    assert.equal(
      session.current,
      reason === "disconnect"
        ? undefined
        : reason === "superseded"
          ? other
          : remote,
    );
  });
}

test("an integration that needs attention stops the retry, one that is starting does not", async () => {
  for (const failure of [
    new SetupRequired("inactive"),
    new SetupRequired("outdated"),
    new SetupRequired("unconfigured"),
    new SetupRequired("inactive", true),
    new SetupRequired("missing"),
  ]) {
    const retry = new Reconnect(async () => {});
    const reports: Error[] = [];
    let attempts = 0;
    await retry.run(
      true,
      async () => {
        if (++attempts === 20) return remote;
        throw failure;
      },
      { stopped: (error) => void reports.push(error!) },
    );
    assert.equal(attempts, failure.starting ? 20 : 1);
    assert.deepEqual(reports, failure.starting ? [] : [failure]);
  }
});

test("a saved login can expire while switching homes without cancelling the new connection", async () => {
  const changes: (Remote | undefined)[] = [];
  const session = new Session((next) => changes.push(next));
  let expire!: () => void;
  let disposed = 0;
  const first = await session.switchTo(
    async (closed) => {
      expire = () => closed("closed");
      return remote;
    },
    undefined,
    async () => ({
      dispose() {
        disposed++;
      },
    }),
  );
  const { candidate } = newCandidate();
  const switching = session.switchTo(async () => candidate);
  expire();
  assert.equal(await switching, candidate);
  assert.equal(disposed, 1);
  assert.deepEqual(changes, [first, undefined, candidate]);
  expire();
  assert.equal(session.current, candidate);
});

test("saved sign-in listeners are released on cancellation, rejection and manual disconnect", async () => {
  const session = new Session(() => {});
  const { candidate, closes } = newCandidate();
  const cancel = new AbortController();
  let disposed = 0;
  const watch = async () => ({
    dispose() {
      disposed++;
    },
  });
  await session.switchTo(async () => remote);
  await session.watchSaved(remote, watch);
  await assert.rejects(
    session.switchTo(
      async () => candidate,
      cancel.signal,
      async () => {
        cancel.abort();
        return watch();
      },
    ),
  );
  assert.equal(disposed, 1);
  assert.equal(session.current, remote);
  await assert.rejects(
    session.switchTo(
      async () => candidate,
      undefined,
      async () => {
        throw new AuthenticationError("Saved session changed.");
      },
    ),
    { code: "auth_invalid" },
  );
  assert.equal(closes(), 2);
  assert.equal(session.current, remote);
  void session.disconnect();
  assert.equal(disposed, 2);
});

test("a delayed watch after saving a new login cannot replace the current listener", async () => {
  const session = new Session(() => {});
  const { candidate } = newCandidate();
  const disposed: string[] = [];
  await session.switchTo(async () => remote);
  let release!: () => void;
  const pending = session.watchSaved(remote, async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return {
      dispose() {
        disposed.push("old");
      },
    };
  });
  await session.switchTo(
    async () => candidate,
    undefined,
    async () => ({
      dispose() {
        disposed.push("new");
      },
    }),
  );
  release();
  await pending;
  assert.deepEqual(disposed, ["old"]);
  void session.disconnect();
  assert.deepEqual(disposed, ["old", "new"]);
});

test("disconnect has a deadline when debugger cleanup stalls", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { candidate, closes } = newCandidate();
  const session = new Session(() => {});
  await session.switchTo(async () => ({
    ...candidate,
    detachDebuggers: new Set([() => new Promise<void>(() => {})]),
  }));
  const done = session.disconnect();
  assert.equal(closes(), 0);
  t.mock.timers.tick(3000);
  await done;
  assert.equal(closes(), 1);
});

test("a cancelled selection never starts a handshake", async () => {
  const session = new Session(() => {});
  let opens = 0;
  await assert.rejects(
    session.switchTo(async () => {
      opens++;
      return remote;
    }, AbortSignal.abort()),
  );
  assert.equal(opens, 0);
});

test(
  "a dropped candidate releases a stalled account guard",
  { timeout: 500 },
  async () => {
    let drop!: (reason?: string) => void;
    const session = new Session(
      () => {},
      async () => new Promise<void>(() => {}),
    );
    const pending = session.switchTo(async (closed) => {
      drop = closed;
      return remote;
    });
    await Promise.resolve();
    drop("disconnected");
    await assert.rejects(pending, { code: "disconnected" });
  },
);

test("a permanent rejection during the account check stops recovery", async () => {
  for (const reason of [
    "unauthorized",
    "invalid_response",
    "negotiation_required",
    "closed",
  ]) {
    let calls = 0;
    let drop!: (reason: string) => void;
    const session = new Session(
      () => assert.fail("published a rejected candidate"),
      async () => {
        drop(reason);
      },
    );
    const retry = new Reconnect(async () => {});
    await retry.run(true, (signal) =>
      session.switchTo(async (closed) => {
        calls++;
        drop = closed;
        return remote;
      }, signal),
    );
    assert.equal(calls, 1, reason);
  }
});

test("cancel while reading saved credentials disposes a late listener", async () => {
  const session = new Session(() => {});
  const controller = new AbortController();
  const { candidate, closes } = newCandidate();
  let resolve!: () => void;
  let disposed = 0;
  const pending = session.switchTo(
    async () => candidate,
    controller.signal,
    async () => {
      await new Promise<void>((done) => {
        resolve = done;
      });
      return {
        dispose() {
          disposed++;
        },
      };
    },
  );
  await Promise.resolve();
  controller.abort();
  await assert.rejects(pending, { code: "disconnected" });
  assert.equal(closes(), 1);
  resolve();
  await new Promise((done) => setImmediate(done));
  assert.equal(disposed, 1);
  assert.equal(session.current, undefined);
});
