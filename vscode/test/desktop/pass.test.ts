import assert from "node:assert/strict";
import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import http from "node:http";
import https from "node:https";
import type { AddressInfo, Server } from "node:net";
import test, { type TestContext } from "node:test";
import type { TLSSocket } from "node:tls";

import { WebSocketServer } from "ws";

import { explaining } from "../../src/connection/diagnosis.ts";
import type { Address } from "../../src/connection/home.ts";
import type { HomeProblem } from "../../src/connection/home-problem.ts";
import {
  type CertificateProblem,
  readCertificate,
} from "../../src/desktop/certificate.ts";
import { probeWebSocket } from "../../src/desktop/diagnosis.ts";
import { homeFetch, knowPasses, type Pass } from "../../src/desktop/pass.ts";
import { desktopSocket } from "../../src/desktop/socket.ts";
import { certificates, password } from "./certificates.ts";

const { server: identity, expires, ...files } = certificates();
const strict = { requestCert: true, rejectUnauthorized: true };
const secret = "the value of a header";
const headers = { "X-Example-Id": "someone", "X-Example-Secret": secret };

function certificateOf(file: Buffer) {
  const found = readCertificate(file, password);
  assert.ok(typeof found === "object");
  return found;
}

const passes = (address: Address, pass: Pass) => knowPasses([[address, pass]]);

type Answer = (request: IncomingMessage, response: ServerResponse) => void;

async function listen(t: TestContext, server: Server, scheme: string) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    if (server instanceof http.Server || server instanceof https.Server)
      server.closeAllConnections();
  });
  const { port } = server.address() as AddressInfo;
  return `${scheme}://127.0.0.1:${port}/` as Address;
}

// Whoever gets in is written down by the name in the certificate.
async function guardedHome(
  t: TestContext,
  options: https.ServerOptions = {},
  answer: Answer = (_, response) => response.end("{}"),
) {
  const seen: { who?: string; path?: string; request: IncomingMessage }[] = [];
  function note(request: IncomingMessage) {
    const subject = (request.socket as TLSSocket).getPeerCertificate().subject;
    const who = subject?.CN;
    seen.push({ who: String(who), path: request.url, request });
  }
  const server = https.createServer(
    { ...identity, ...options },
    (request, response) => {
      note(request);
      answer(request, response);
    },
  );
  const sockets = new WebSocketServer({ server });
  sockets.on("connection", (socket, request) => {
    note(request);
    socket.send("hello");
  });
  t.after(() => sockets.clients.forEach((client) => client.terminate()));
  t.after(() => knowPasses([]));
  return { address: await listen(t, server, "https"), seen };
}

async function hello(address: Address) {
  const socket = desktopSocket(address.replace("https:", "wss:") + "api/ws");
  const message = await new Promise((resolve, reject) => {
    socket.onmessage = ({ data }) => resolve(data);
    socket.onclose = () => reject(new Error("closed"));
  });
  socket.close();
  return message;
}

const failure = (work: Promise<unknown>) =>
  work.then(
    () => assert.fail("it worked"),
    (error: HomeProblem) => error,
  );

test("a home without a pass has the same fetch as ever", async (t) => {
  const answer = new Response();
  const fetched = t.mock.method(globalThis, "fetch", async () => answer);
  t.mock.method(https, "request", () => assert.fail("another way out"));
  const url = new URL("https://home.example/auth/token");
  const init = { method: "POST" };
  assert.equal(await homeFetch(url, init), answer);
  assert.deepEqual(fetched.mock.calls[0].arguments, [url, init]);

  // Nor does it get the pass of another address, not even of the same host.
  t.after(() => knowPasses([]));
  for (const other of [
    "https://home.example:8443/",
    "https://home.example.org/",
    "https://outside.example/",
    "http://home.example/",
  ]) {
    passes(other as Address, { headers });
    assert.equal(await homeFetch(url, init), answer);
  }
});

for (const maxVersion of ["TLSv1.2", "TLSv1.3"] as const)
  test(`a certificate gets everything through with ${maxVersion}`, async (t) => {
    const { address, seen } = await guardedHome(t, { ...strict, maxVersion });
    const url = new URL("auth/token", address);
    const init = { method: "POST", body: new URLSearchParams({ a: "b" }) };
    await assert.rejects(homeFetch(url, init), TypeError);
    await assert.rejects(hello(address));
    assert.equal(seen.length, 0);

    passes(address, { certificate: certificateOf(files.lee) });
    const response = await homeFetch(url, init);
    assert.deepEqual(await response.json(), {});
    assert.match(
      seen[0].request.headers["content-type"]!,
      /^application\/x-www-form-urlencoded/,
    );
    assert.equal(await hello(address), "hello");
    assert.equal(await probeWebSocket(address), "upgraded");

    // The next one counts at once, also while the first still has a line open.
    passes(address, { certificate: certificateOf(files.sam) });
    await homeFetch(url, init);
    assert.deepEqual(
      seen.map(({ who }) => who),
      ["lee", "lee", "lee", "sam"],
    );

    knowPasses([]);
    await assert.rejects(homeFetch(url, init), TypeError);
    assert.equal(seen.length, 4);
  });

test("headers go along with everything, and never change the own ones", async (t) => {
  const { address, seen } = await guardedHome(t);
  passes(address, { headers: { ...headers, Accept: "text/plain" } });
  await homeFetch(new URL("api/mcp", address), {
    method: "POST",
    headers: { Authorization: "Bearer token", Accept: "application/json" },
    body: "{}",
  });
  await hello(address);
  await probeWebSocket(address);
  await homeFetch(address, { method: "POST" });
  await homeFetch(address, { method: "DELETE" });
  assert.equal(seen.length, 5);
  for (const { request } of seen)
    assert.equal(request.headers["x-example-secret"], secret);
  assert.equal(seen[0].request.headers.accept, "application/json");
  assert.equal(seen[0].request.headers.authorization, "Bearer token");
  // Not every proxy takes a body in parts.
  assert.deepEqual(
    [seen[0], ...seen.slice(3)].map(({ request }) => [
      request.headers["content-length"],
      request.headers["transfer-encoding"],
    ]),
    [
      ["2", undefined],
      ["0", undefined],
      [undefined, undefined],
    ],
  );
});

test("a redirect is never followed", async (t) => {
  const other = await guardedHome(t);
  const { address, seen } = await guardedHome(t, {}, (_, response) =>
    response.writeHead(307, { Location: other.address }).end(),
  );
  passes(address, { headers });
  for (const redirect of ["error", "follow", undefined] as const)
    await assert.rejects(
      homeFetch(address, { method: "POST", redirect }),
      TypeError,
    );
  const manual = await homeFetch(address, { redirect: "manual" });
  assert.equal(manual.status, 307);
  assert.equal(seen.length, 4);
  assert.equal(other.seen.length, 0);
});

test("an answer comes in parts, and stopping it stops the home", async (t) => {
  let more!: () => void;
  const { address, seen } = await guardedHome(t, {}, (_, response) => {
    response.write("one");
    more = () => response.write("two");
  });
  passes(address, { headers });
  const controller = new AbortController();
  const { signal } = controller;
  const response = await homeFetch(address, { method: "POST", signal });
  const reader = response.body!.getReader();
  assert.equal(Buffer.from((await reader.read()).value!).toString(), "one");
  more();
  assert.equal(Buffer.from((await reader.read()).value!).toString(), "two");

  const { socket } = seen[0].request;
  const closed = once(socket, "close");
  controller.abort();
  await assert.rejects(reader.read());
  await closed;
  await assert.rejects(homeFetch(address, { signal }), { name: "AbortError" });
});

test("a failure keeps its code, and nothing of what was sent", async (t) => {
  const closed = await listen(t, http.createServer(), "https");
  passes(closed, { headers });
  t.after(() => knowPasses([]));
  t.mock.method(https, "request", (...given: [URL, object]) => {
    const request = http.request("http://127.0.0.1:1/", given[1]);
    const error = Object.assign(new Error(secret), { code: "ECONNREFUSED" });
    queueMicrotask(() => request.destroy(error));
    return request;
  });
  const error = await failure(homeFetch(closed, {}));
  assert.equal((error.cause as { code?: string }).code, "ECONNREFUSED");
  assert.ok(
    !JSON.stringify([String(error), String(error.cause)]).includes(secret),
  );
});

test("nothing is sent with a certificate that has expired", async (t) => {
  const { address, seen } = await guardedHome(t, strict);
  passes(address, { certificate: certificateOf(files.lee) });
  t.mock.timers.enable({ apis: ["Date"], now: expires + 24 * 3600 * 1000 });
  for (const work of [
    () => homeFetch(address, {}),
    () => probeWebSocket(address),
    async () => desktopSocket(address.replace("https:", "wss:")),
  ]) {
    const problem = await failure(work());
    assert.equal(problem.code, "expired_certificate");
    assert.deepEqual(problem.past, { address, ways: ["certificate"] });
    assert.match(problem.message, /has expired/);
  }
  assert.equal(seen.length, 0);
});

for (const [maxVersion, expected] of [
  ["TLSv1.3", /asks for a client certificate/],
  ["TLSv1.2", /may ask for a client certificate/],
] as const)
  test(`a missing certificate is what is in the way with ${maxVersion}`, async (t) => {
    const { address } = await guardedHome(t, { ...strict, maxVersion });
    const problem = await failure(explaining(probeWebSocket)(address));
    assert.equal(problem.code, "in_the_way");
    assert.match(problem.message, expected);
    assert.deepEqual(problem.past, { address, ways: ["certificate"] });
  });

test("a file is checked before anything uses it", (t) => {
  const problem = (file: Buffer, secret = password): CertificateProblem => {
    const found = readCertificate(file, secret);
    assert.ok(typeof found === "string");
    return found;
  };
  assert.equal(problem(files.lee, "something else"), "wrong_password");
  assert.equal(problem(files.lee, ""), "wrong_password");
  assert.equal(problem(files.withoutKey), "no_key");
  assert.equal(problem(Buffer.from("a letter")), "unreadable");
  assert.equal(problem(Buffer.alloc(0)), "unreadable");
  assert.equal(typeof readCertificate(files.withoutPassword, ""), "object");

  const day = 24 * 3600 * 1000;
  assert.ok(Math.abs(certificateOf(files.lee).expires - expires) < day);
  t.mock.timers.enable({ apis: ["Date"], now: expires + day });
  assert.equal(problem(files.lee), "expired");
});
