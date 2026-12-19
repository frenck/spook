import assert from "node:assert/strict";
import test from "node:test";
import { connectionFailure } from "../../src/connection/diagnosis.ts";
import { studioHome } from "../../src/connection/home.ts";
import { editorError } from "../../src/protocol/client.ts";
import { AuthenticationError } from "../../src/protocol/handshake.ts";

const home = "https://home.example/secret/";
const disconnected = editorError("disconnected");
function failure(code: string) {
  return Object.assign(new Error("secret"), { code });
}

test("use local recovery guidance and never echo connection errors", async () => {
  let calls = 0;
  for (const [error, expected] of [
    [new AuthenticationError("secret"), /Sign in again/],
    [failure("unauthorized"), /administrator/],
    [failure("home_assistant_too_old"), /Update Home Assistant/],
    [failure("server_too_old"), /Update the Spook integration/],
    [failure("client_too_old"), /Update the Spook extension/],
    [failure("unknown_command"), /editor feature/],
    [failure("timeout"), /in time/],
    [failure("unknown"), /address/],
    [
      new TypeError("secret", { cause: failure("CERT_HAS_EXPIRED") }),
      /certificate/,
    ],
    [new DOMException("secret", "TimeoutError"), /in time/],
  ] as const) {
    const message = await connectionFailure(error, home, async () => {
      calls++;
      return "refused";
    });
    assert.match(message, expected);
    assert.doesNotMatch(message, /secret/);
  }
  assert.equal(calls, 0);
});

test("use only evidence available to the extension host", async () => {
  const diagnose = (code: string) =>
    connectionFailure(disconnected, home, async () => {
      throw failure(code);
    });
  assert.match(await diagnose("ENOTFOUND"), /hostname/);
  assert.match(await diagnose("ECONNREFUSED"), /Cannot reach/);
  assert.match(await diagnose("ERR_TLS_CERT_ALTNAME_INVALID"), /certificate/);
  assert.match(await diagnose("ETIMEDOUT"), /in time/);
  assert.doesNotMatch(await diagnose("unknown"), /secret/);
  assert.match(await connectionFailure(disconnected, home), /browser/);
  for (const [result, expected] of [
    ["refused", /refused the WebSocket/],
    ["upgraded", /Reconnect/],
    ["unavailable", /unavailable/],
  ] as const) {
    const message = await connectionFailure(
      disconnected,
      home,
      async (address) => {
        assert.equal(address, home);
        return result;
      },
    );
    assert.match(message, expected);
  }
});

test("never probe Studio Code Server or a cancelled connection", async () => {
  let calls = 0;
  const probe = async () => {
    calls++;
    return "refused" as const;
  };
  await connectionFailure(disconnected, home, probe, AbortSignal.abort());
  assert.match(
    await connectionFailure(disconnected, studioHome, probe),
    /Studio Code Server/,
  );
  assert.match(
    await connectionFailure(failure("auth_invalid"), studioHome),
    /Restart/,
  );
  assert.equal(calls, 0);
});
