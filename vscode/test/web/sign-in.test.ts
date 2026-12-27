import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";

import type { PendingLogin } from "../../src/connection/controller.ts";
import type { Home } from "../../src/connection/home.ts";
import type { Offer } from "../../src/connection/host.ts";
import { mayPass } from "../../src/connection/reconnect.ts";
import type { WebSessions } from "../../src/web/sessions.ts";
import { deferred } from "../wait-for.ts";
import {
  callbackAddress,
  createHost,
  disposeAll,
  type Host,
  registerWebSignIn,
} from "./vscode-host.ts";

const home = "https://home.example/";
const jwt = "aaaa.bbbb.cccc";
const addresses = (sessions: WebSessions) =>
  sessions.homes().map(({ home }) => home);

function answer(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

// Stands in for the network. Nothing in these tests talks to a real server.
function network(
  t: TestContext,
  respond: (fields: URLSearchParams) => Response | Promise<Response>,
) {
  const requests: { url: string; fields: URLSearchParams }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: URL, init: RequestInit) => {
    const fields = new URLSearchParams(String(init.body));
    requests.push({ url: String(url), fields });

    return respond(fields);
  }) as unknown as typeof fetch;
  t.after(() => {
    globalThis.fetch = original;
  });

  return requests;
}

function tokens(fields: URLSearchParams) {
  return fields.get("grant_type") === "refresh_token"
    ? answer({ access_token: "fresh" })
    : answer({ access_token: "access", refresh_token: "refresh" });
}

// Plays the browser: reads the login address, then calls back from outside
// the sign-in, the way the editor does.
function browser(host: Host, callbacks: (state: string) => string[]) {
  const seen: URL[] = [];
  host.openExternal = (target) => {
    const login = new URL(String(target));
    seen.push(login);
    host.opened.push(login.href);

    setTimeout(() => {
      for (const query of callbacks(login.searchParams.get("state")!)) {
        host.handler!.handleUri({ path: "/callback", query });
      }
    }, 0);

    return true;
  };

  return seen;
}

function setup(t: TestContext) {
  const host = createHost();
  t.after(() => disposeAll(host));

  const { signIn, sessions } = registerWebSignIn(host.context);
  return {
    host,
    sessions,
    // Most of these are about somebody whose connection works, and then the
    // controller accepts the sign-in. The others decide that themselves.
    async signIn(
      home: Home,
      signal?: AbortSignal,
      stage?: (login: PendingLogin) => void,
      offer?: Offer,
    ) {
      if (stage) return signIn(home, signal, stage, offer);
      let login: PendingLogin | undefined;
      const token = await signIn(home, signal, (session) => {
        login = session;
      });
      await login?.accept();
      return token;
    },
  };
}

test("sign in through the editor callback with PKCE", async (t) => {
  const requests = network(t, tokens);
  const { host, signIn } = setup(t);
  const seen = browser(host, (state) => [
    "code=forged&state=wrong",
    "code=forged&state=" + state + "&state=" + state,
    "code=good&state=" + state,
    "code=replayed&state=" + state,
  ]);

  assert.equal(await signIn({ home }), "access");

  assert.match(
    host.titles[0],
    /^Sign in to https:\/\/home\.example\/ .*another address, do not sign in/,
  );
  const login = seen[0];
  assert.equal(login.origin + login.pathname, home + "auth/authorize");
  assert.equal(login.searchParams.get("client_id"), "https://vscode.dev/");
  assert.equal(login.searchParams.get("redirect_uri"), callbackAddress);
  assert.equal(login.searchParams.get("response_type"), "code");
  assert.match(login.searchParams.get("state")!, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(login.searchParams.get("code_challenge_method"), "S256");

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, home + "auth/token");
  assert.equal(requests[0].fields.get("code"), "good");
  assert.equal(requests[0].fields.get("client_id"), "https://vscode.dev/");
  assert.equal(requests[0].fields.get("redirect_uri"), callbackAddress);
  assert.equal(
    createHash("sha256")
      .update(requests[0].fields.get("code_verifier")!)
      .digest("base64url"),
    login.searchParams.get("code_challenge"),
  );
  assert.deepEqual(host.warnings, []);
});

test("ignore a callback when no sign-in is waiting", (t) => {
  const { host } = setup(t);

  assert.doesNotThrow(() =>
    host.handler!.handleUri({ path: "/callback", query: "code=a&state=b" }),
  );
});

test("ignore a callback for another path", async (t) => {
  const requests = network(t, tokens);
  const { host, signIn } = setup(t);
  host.openExternal = (target) => {
    const state = new URL(String(target)).searchParams.get("state")!;
    setTimeout(() => {
      host.handler!.handleUri({
        path: "/other",
        query: "code=wrong&state=" + state,
      });
      host.handler!.handleUri({
        path: "/callback",
        query: "code=right&state=" + state,
      });
    }, 0);

    return true;
  };

  assert.equal(await signIn({ home }), "access");
  assert.equal(requests[0].fields.get("code"), "right");
});

test("reuse the session in memory, then revoke it on dispose", async (t) => {
  const requests = network(t, tokens);
  const { host, signIn } = setup(t);
  browser(host, (state) => ["code=good&state=" + state]);

  assert.equal(await signIn({ home }), "access");
  assert.equal(await signIn({ home }), "fresh");
  assert.equal(host.opened.length, 1);
  assert.equal(requests[1].fields.get("grant_type"), "refresh_token");
  assert.equal(requests[1].fields.get("refresh_token"), "refresh");

  disposeAll(host);
  assert.equal(requests[2].url, home + "auth/revoke");
  assert.equal(requests[2].fields.get("token"), "refresh");
});

test("sign in again when Home Assistant forgot the session", async (t) => {
  let forgotten = false;
  network(t, (fields) => {
    if (fields.get("grant_type") !== "refresh_token") return tokens(fields);
    forgotten = true;

    return answer({ error: "invalid_grant" }, 400);
  });
  const { host, signIn } = setup(t);
  browser(host, (state) => ["code=good&state=" + state]);

  await signIn({ home });
  assert.equal(await signIn({ home }), "access");
  assert.equal(forgotten, true);
  assert.equal(host.opened.length, 2);
});

test("offer the manual token when the callback is unusable", async (t) => {
  const requests = network(t, tokens);
  const { host, signIn } = setup(t);
  host.resolved = "vscode://frenck.spook/callback";
  host.warningChoice = "Paste Access Token";
  host.tokenInput = ` ${jwt} `;

  assert.equal(await signIn({ home }), jwt);
  assert.deepEqual(host.opened, []);
  assert.equal(requests.length, 0);
  assert.match(host.warnings[0], /cannot receive a callback/);

  const { validate } = host.inputs[0];
  assert.equal(validate?.(jwt), undefined);
  assert.match(validate?.("not a token") ?? "", /does not look like/);
});

test("never use the manual token without being asked", async (t) => {
  network(t, tokens);
  const { host, signIn } = setup(t);
  host.resolved = "http://vscode.dev/callback";
  host.tokenInput = jwt;

  assert.equal(await signIn({ home }), undefined);
  assert.equal(host.warnings.length, 1);
  assert.deepEqual(host.inputs, []);
});

test("offer the manual token when the browser cannot read the answer", async (t) => {
  network(t, () => {
    throw new TypeError("Failed to fetch");
  });
  const { host, signIn } = setup(t);
  browser(host, (state) => ["code=good&state=" + state]);
  host.warningChoice = "Paste Access Token";
  host.tokenInput = jwt;

  assert.equal(await signIn({ home }), jwt);
  assert.match(host.warnings[0], /could not read the answer/);
});

test("the manual token is an offer, and its input closes when that is over", async (t) => {
  network(t, tokens);
  const { host, signIn } = setup(t);
  host.openExternal = () => false;
  host.warningChoice = "Paste Access Token";
  const input = deferred<string>();
  host.tokenInput = input.promise;
  const controller = new AbortController();
  let offers = 0;
  const offer: Offer = (answer) => {
    offers++;
    return answer;
  };
  const signingIn = signIn({ home }, controller.signal, () => {}, offer);
  await setImmediate();
  assert.deepEqual([offers, host.inputs[0].closed], [1, false]);

  controller.abort();
  assert.equal(host.inputs[0].closed, true);
  input.resolve(jwt);
  assert.equal(await signingIn, undefined);
});

test("offer the manual token when Home Assistant refuses", async (t) => {
  network(t, () => answer({ error: "invalid_request" }, 400));
  const { host, signIn } = setup(t);
  browser(host, (state) => ["code=good&state=" + state]);

  assert.equal(await signIn({ home }), undefined);
  assert.match(host.warnings[0], /did not accept/);
});

test("offer the manual token when the browser reports an error", async (t) => {
  const requests = network(t, tokens);
  const { host, signIn } = setup(t);
  browser(host, (state) => ["error=access_denied&state=" + state]);

  assert.equal(await signIn({ home }), undefined);
  assert.match(host.warnings[0], /did not allow/);
  assert.equal(requests.length, 0);
});

test("offer the manual token when the browser does not open", async (t) => {
  const requests = network(t, tokens);
  const { host, signIn } = setup(t);
  host.openExternal = () => false;

  assert.equal(await signIn({ home }), undefined);
  assert.match(host.warnings[0], /browser did not open/);
  assert.equal(requests.length, 0);
});

test("stay quiet when the person cancels", async (t) => {
  const requests = network(t, tokens);
  const { host, signIn } = setup(t);
  host.openExternal = () => {
    setTimeout(() => host.cancel(), 0);

    return true;
  };

  assert.equal(await signIn({ home }), undefined);
  assert.deepEqual(host.warnings, []);
  assert.equal(requests.length, 0);

  // Whatever arrives later finds nothing waiting.
  host.handler!.handleUri({ path: "/callback", query: "code=late&state=x" });
});

test("give up when the browser never comes back", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  network(t, tokens);
  const { host, signIn } = setup(t);
  host.openExternal = () => true;

  const result = signIn({ home });
  await setImmediate();
  t.mock.timers.tick(180000);

  assert.equal(await result, undefined);
  assert.match(host.warnings[0], /did not come back in time/);
});

test("let a newer sign-in replace an older one", async (t) => {
  const requests = network(t, tokens);
  const { host, signIn } = setup(t);
  const states: string[] = [];
  let opened!: () => void;
  const firstBrowser = new Promise<void>((resolve) => {
    opened = resolve;
  });
  host.openExternal = (target) => {
    states.push(new URL(String(target)).searchParams.get("state")!);
    if (states.length === 1) opened();
    if (states.length === 2) {
      setTimeout(() => {
        // The state of the replaced sign-in is useless now.
        host.handler!.handleUri({
          path: "/callback",
          query: "code=old&state=" + states[0],
        });
        host.handler!.handleUri({
          path: "/callback",
          query: "code=new&state=" + states[1],
        });
      }, 0);
    }

    return true;
  };

  const first = signIn({ home });
  await firstBrowser;
  const second = signIn({ home: "https://other.example/" });

  assert.equal(await first, undefined);
  assert.equal(await second, "access");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].fields.get("code"), "new");
  assert.deepEqual(host.warnings, []);
});

test("refuse an address the web editor cannot reach", async (t) => {
  const { host, signIn } = setup(t);

  assert.equal(await signIn({ home: "not an address" }), undefined);
  assert.equal(
    await signIn({ home: "http://homeassistant.local:8123" }),
    undefined,
  );
  assert.equal(host.errors.length, 2);
  assert.deepEqual(host.opened, []);
  assert.deepEqual(host.warnings, []);
});

test("allow a Home Assistant on this machine over http", async (t) => {
  network(t, tokens);
  const { host, signIn } = setup(t);
  browser(host, (state) => ["code=good&state=" + state]);

  assert.equal(await signIn({ home: "http://localhost:8123" }), "access");
  assert.equal(await signIn({ home: "http://[::1]:8123" }), "access");
});

test("refresh in this tab only and revoke a single home without touching the other", async (t) => {
  const requests = network(t, tokens);
  const { host, signIn, sessions } = setup(t);
  browser(host, (state) => ["code=good&state=" + state]);
  await signIn({ home });
  const other = "https://other.example/ha/";
  await signIn({ home: other });
  assert.deepEqual(addresses(sessions), [home, other]);
  assert.equal(await sessions.refresh(home), "fresh");
  await sessions.signOut(home);
  assert.equal(await sessions.refresh(home), undefined);
  assert.equal(requests.at(-1)?.url, home + "auth/revoke");
  assert.deepEqual(addresses(sessions), [other]);
  assert.equal(await sessions.refresh(other), "fresh");
  assert.equal(requests.at(-1)?.url, other + "auth/token");
  assert.equal(host.opened.length, 2);
});

test("a server outage preserves the session for a silent retry", async (t) => {
  let offline = true;
  network(t, (fields) =>
    offline && fields.get("grant_type") === "refresh_token"
      ? answer({}, 503)
      : tokens(fields),
  );
  const { host, signIn, sessions } = setup(t);
  browser(host, (state) => ["code=good&state=" + state]);
  await signIn({ home });
  await assert.rejects(sessions.refresh(home), { code: "disconnected" });
  offline = false;
  assert.equal(await sessions.refresh(home), "fresh");
  assert.equal(host.opened.length, 1);
});

for (const [how, respond] of [
  ["an error of a proxy", () => answer({}, 503)],
  [
    "no answer",
    () => {
      throw new TypeError("Failed to fetch");
    },
  ],
] as [string, () => Response][]) {
  test(`a new sign-in survives a restart that gives ${how}`, async (t) => {
    network(t, (fields) =>
      fields.get("grant_type") === "refresh_token" ? respond() : tokens(fields),
    );
    const { host, signIn } = setup(t);
    browser(host, (state) => ["code=good&state=" + state]);
    let login!: PendingLogin;
    await signIn({ home }, undefined, (staged) => (login = staged));
    await assert.rejects(
      login.renew!(new AbortController().signal),
      (error: Error) => mayPass(error),
    );
  });
}

// A signed-in tab, on a home that takes its time to answer a refresh.
async function slowRefresh(t: TestContext) {
  const refresh = deferred<Response>();
  network(t, (fields) =>
    fields.get("grant_type") === "refresh_token"
      ? refresh.promise
      : tokens(fields),
  );
  const { host, signIn, sessions } = setup(t);
  browser(host, (state) => ["code=good&state=" + state]);
  await signIn({ home });
  return { host, signIn, sessions, finish: refresh.resolve };
}

test("a late token response cannot revive a signed-out tab session", async (t) => {
  const { sessions, finish } = await slowRefresh(t);
  const pending = sessions.refresh(home);
  await sessions.signOut(home);
  finish(answer({ access_token: "stale" }));
  assert.equal(await pending, undefined);
  assert.deepEqual(addresses(sessions), []);
});

test("signing out during a refresh does not start a new browser sign-in", async (t) => {
  const { host, signIn, sessions, finish } = await slowRefresh(t);
  const pending = signIn({ home });
  await sessions.signOut(home);
  finish(answer({ access_token: "stale" }));
  assert.equal(await pending, undefined);
  assert.deepEqual(addresses(sessions), []);
  assert.equal(host.opened.length, 1);
  assert.deepEqual(host.warnings, []);
});

test("only the latest sign-in may open the browser after the refresh check", async (t) => {
  const requests = network(t, tokens);
  const { host, signIn } = setup(t);
  browser(host, (state) => ["code=good&state=" + state]);
  const first = signIn({ home });
  const second = signIn({ home: "https://other.example/" });
  assert.equal(await first, undefined);
  assert.equal(await second, "access");
  assert.equal(host.opened.length, 1);
  assert.equal(requests[0].url, "https://other.example/auth/token");
});

test("cancel during token exchange discards late credentials without prompting", async (t) => {
  const { host, signIn, sessions } = setup(t);
  const requests = network(t, (fields) => {
    if (fields.has("code")) host.cancel();
    return tokens(fields);
  });
  browser(host, (state) => ["code=good&state=" + state]);
  assert.equal(await signIn({ home }), undefined);
  assert.deepEqual(addresses(sessions), []);
  assert.deepEqual(host.warnings, []);
  assert.equal(requests[1].url, home + "auth/revoke");
  assert.equal(requests[1].fields.get("token"), "refresh");
});

test("dispose before the browser opens prevents this and later sign-ins", async (t) => {
  const requests = network(t, tokens);
  const { host, signIn } = setup(t);
  browser(host, (state) => ["code=good&state=" + state]);
  const pending = signIn({ home });
  disposeAll(host);
  assert.equal(await pending, undefined);
  assert.equal(await signIn({ home }), undefined);
  assert.deepEqual(host.opened, []);
  assert.deepEqual(requests, []);
});

test("only an accepted login can refresh the tab session", async (t) => {
  const requests = network(t, tokens);
  const { host, signIn, sessions } = setup(t);
  browser(host, (state) => ["code=good&state=" + state]);
  const staged: PendingLogin[] = [];
  const stage = (login: PendingLogin) => staged.push(login);
  assert.equal(await signIn({ home }, undefined, stage), "access");
  assert.deepEqual(addresses(sessions), []);
  assert.equal(await sessions.refresh(home), undefined);
  await staged[0].accept();
  staged[0].discard();
  assert.deepEqual(addresses(sessions), [home]);
  assert.equal(await signIn({ home }, undefined, stage), "fresh");
  assert.equal(staged.length, 1);
  assert.equal(requests.length, 2);
});

for (const reason of ["discard", "abort", "dispose", "supersede"]) {
  test(
    reason + " revokes pending credentials once and blocks a late acceptance",
    async (t) => {
      const requests = network(t, tokens);
      const { host, signIn, sessions } = setup(t);
      browser(host, (state) => ["code=good&state=" + state]);
      const controller = new AbortController();
      let staged!: PendingLogin;
      await signIn({ home }, controller.signal, (login) => {
        staged = login;
      });
      if (reason === "abort") controller.abort();
      else if (reason === "dispose") disposeAll(host);
      else if (reason === "supersede")
        await signIn({ home: "https://other.example/" });
      else staged.discard();
      await staged.accept();
      staged.discard();
      assert.equal(sessions.signal(home), undefined);
      const revoked = requests.filter(
        ({ url }) => url === home + "auth/revoke",
      );
      assert.equal(revoked.length, 1);
      assert.equal(revoked[0].fields.get("token"), "refresh");
    },
  );
}
