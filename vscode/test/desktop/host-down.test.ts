import assert from "node:assert/strict";
import test from "node:test";
import { Reconnect } from "../../src/connection/reconnect.ts";
import { refreshSaved } from "../../src/desktop/oauth.ts";

for (const code of [
  "EHOSTUNREACH",
  "EHOSTDOWN",
  "ENETDOWN",
  "UND_ERR_HEADERS_TIMEOUT",
])
  test(`${code} keeps automatic reconnection going`, async (t) => {
    let attempts = 0;
    t.mock.method(globalThis, "fetch", async () => {
      attempts++;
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
    await new Reconnect(async () => {}).run(false, async (signal) => {
      await refreshSaved(homes, "https://one.example/", signal);
      return undefined;
    });
    assert.equal(attempts, 6, `attempts: ${attempts}`);
  });
