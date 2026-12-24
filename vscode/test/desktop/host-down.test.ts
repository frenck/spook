import assert from "node:assert/strict";
import test from "node:test";
import { Reconnect } from "../../src/connection/reconnect.ts";
import { refreshSaved } from "../../src/desktop/oauth.ts";
import { homeURL } from "../../src/connection/home.ts";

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
    const homes = {
      get: async () => ({
        home: "https://one.example/",
        clientId: "c",
        refreshToken: "r",
      }),
    };
    await retry.run(false, async (signal) => {
      await refreshSaved(
        homes,
        "https://one.example/",
        homeURL("https://one.example/"),
        signal,
      );
      return undefined;
    });
    assert.equal(attempts, 20, `attempts: ${attempts}`);
  });
