import assert from "node:assert/strict";
import test from "node:test";

import { homeURL } from "../../src/connection/home.ts";
import { Reconnect } from "../../src/connection/reconnect.ts";
import { refreshSaved } from "../../src/desktop/oauth.ts";
import { answering } from "../../src/desktop/route.ts";

for (const code of [
  "EHOSTUNREACH",
  "EHOSTDOWN",
  "ENETDOWN",
  "UND_ERR_HEADERS_TIMEOUT",
])
  test(`${code} keeps automatic reconnection going`, async (t) => {
    let attempts = 0;
    const retry = new Reconnect(async () => {});
    t.mock.method(globalThis, "fetch", async () => {
      if (++attempts === 20) retry.cancel();
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error(code), { code }),
      });
    });
    const address = homeURL("https://one.example/");
    const saved = { home: address, clientId: "c", refreshToken: "r" };
    await retry.run(false, async (signal) => {
      await refreshSaved({ get: async () => saved }, saved, address, signal);
      return undefined;
    });
    assert.equal(attempts, 20, `attempts: ${attempts}`);
  });

// With more addresses, the first thing that fails is looking who answers.
for (const [code, passes] of [
  ["ECONNREFUSED", true],
  ["ENOTFOUND", true],
  ["ECONNRESET", true],
  ["CERT_HAS_EXPIRED", false],
] as const)
  test(`${code} at every address ${passes ? "can pass" : "ends the retry"}`, async () => {
    let attempts = 0;
    const retry = new Reconnect(async () => {});
    const addresses = ["https://one.example/", "https://two.example/"];
    await retry.run(false, async (signal) => {
      if (++attempts === 20) retry.cancel();
      await answering(
        addresses.map(homeURL),
        async () => {
          throw Object.assign(new Error(code), { code });
        },
        signal,
        { headStart: 0, patience: 0 },
      );
      return undefined;
    });
    assert.equal(attempts, passes ? 20 : 1);
  });
