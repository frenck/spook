import assert from "node:assert/strict";
import crypto, { createHmac } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import test, { type TestContext } from "node:test";

import { mcpGrant, refresh, revoke } from "../../src/desktop/oauth.ts";
import { prove } from "../../src/desktop/proof.ts";
import { at, house, impostor, street } from "./street.ts";

const address = at("http://homeassistant.local:8123/");
const token = "refresh-token";
const session = { clientId: "client", refreshToken: token, proves: true };
const soon = () => AbortSignal.timeout(5000);

function reply(t: TestContext, respond: (body: string) => Response) {
  const bodies: string[] = [];
  t.mock.method(globalThis, "fetch", async (_: URL, init: RequestInit) => {
    bodies.push(String(init.body));
    return respond(bodies.at(-1)!);
  });
  return bodies;
}

test("the question proves the sign-in without being it, and is new every time", async (t) => {
  const home = house();
  home.tokens.add(token);
  const { arrived } = street(t, { [address]: home });
  await prove(address, token, soon());
  await prove(address, token, soon());

  const [first, second] = arrived.map(({ body }) => JSON.parse(body));
  assert.notEqual(first.nonce, second.nonce);
  assert.match(first.nonce, /^[\da-f]{64}$/);
  // The same calculation as `sign` in the integration.
  assert.deepEqual(first, {
    nonce: first.nonce,
    address,
    proof: createHmac("sha256", token)
      .update("spook editor proof: question\n" + first.nonce + "\n" + address)
      .digest("hex"),
  });
});

test("the home signs the same", async (t) => {
  // The same two are in `tests/ectoplasms/spook/editor/test_proof.py`.
  t.mock.method(crypto, "randomBytes", () =>
    Buffer.from("0123456789abcdef".repeat(4), "hex"),
  );
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  const answer =
    "9c4729244fe75a233eb558a02ec84d546a350198e38028e5ef23893d00a9f065";
  const bodies = reply(t, () => Response.json({ proof: answer }));
  await prove(address, token, soon());
  assert.equal(
    JSON.parse(bodies[0]).proof,
    "f60bdca5df5daaa7ce1e194ee728137c283d7621355ebf3fa1e1f4f3d8d8f522",
  );
});

test("whoever cannot answer gets nothing of the sign-in", async (t) => {
  const answers: Record<string, (body: string) => Response> = {
    "a page of something else": () => new Response("<html>Printer</html>"),
    "another proof": () => Response.json({ proof: "0".repeat(64) }),
    "the question sent back": (body) =>
      Response.json({ proof: JSON.parse(body).proof }),
    "everything sent back": (body) => new Response(body),
    "a very large answer": () => new Response("x".repeat(1_000_000)),
    "no Spook": () => new Response(null, { status: 404 }),
    "a way to somewhere else": () =>
      new Response(null, { status: 307, headers: { location: "/elsewhere" } }),
  };
  for (const [name, respond] of Object.entries(answers)) {
    const bodies = reply(t, respond);
    for (const use of [
      () => refresh(address, session, soon()),
      () => mcpGrant(address, session, soon()),
      () => revoke(address, session),
    ])
      await assert.rejects(use(), { code: "unproven" }, name);
    assert.equal(bodies.length, 3, name);
    assert.ok(!bodies.join().includes(token), name);
    t.mock.restoreAll();
  }
});

test("a home that is on its way out is not a stranger", async (t) => {
  reply(t, () => new Response(null, { status: 502 }));
  await assert.rejects(refresh(address, session, soon()), {
    code: "disconnected",
  });
});

test("HTTPS already says who it is, and an older Spook cannot", async (t) => {
  const secure = at("https://home.example/");
  const home = house();
  home.tokens.add(token);
  const { arrived } = street(t, { [address]: home, [secure]: home });
  assert.ok(await refresh(secure, session, soon()));
  assert.ok(await refresh(address, { ...session, proves: false }, soon()));
  assert.deepEqual(
    arrived.map(({ path }) => path),
    ["auth/token", "auth/token"],
  );
});

test("on plain HTTP the home goes first, then the sign-in", async (t) => {
  const home = house();
  home.tokens.add(token);
  const { arrived, neighbours, got } = street(t, { [address]: home });
  assert.ok(await refresh(address, session, soon()));
  assert.deepEqual(
    arrived.map(({ path }) => path),
    ["api/spook/editor/proof", "auth/token"],
  );

  arrived.length = 0;
  neighbours[address] = impostor;
  await assert.rejects(refresh(address, session, soon()), {
    code: "unproven",
  });
  assert.equal(got(address, token), false);
});
