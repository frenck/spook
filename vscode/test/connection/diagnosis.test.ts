import assert from "node:assert/strict";
import test from "node:test";

import {
  connectionFailure,
  explaining,
} from "../../src/connection/diagnosis.ts";
import { type Address, studioHome } from "../../src/connection/home.ts";
import { editorError } from "../../src/protocol/client.ts";
import { HomeAssistantUpgrade } from "../../src/protocol/compatibility.ts";
import { AuthenticationError } from "../../src/protocol/handshake.ts";

const home = "https://home.example/secret/" as Address;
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

test("upgrade instructions identify the affected host and only show validated versions", async () => {
  const hint = await connectionFailure(
    new HomeAssistantUpgrade("2026.10.1", "2026.12.1"),
    home,
  );
  assert.match(
    hint,
    /Home Assistant 2026\.10\.1.*Update Home Assistant to 2026\.12\.1.*before updating Spook/,
  );
  for (const unsafe of [
    "token=private",
    "2026.2.1\nprivate",
    "2026.12.1b" + "9".repeat(80),
  ]) {
    for (const error of [
      new HomeAssistantUpgrade(unsafe, "2026.12.1"),
      new HomeAssistantUpgrade("2026.10.0", unsafe),
    ]) {
      assert.ok(!(await connectionFailure(error, home)).includes(unsafe));
    }
  }
  assert.match(
    await connectionFailure(failure("client_too_old"), studioHome),
    /Update the Studio Code Server app/,
  );
  assert.match(
    await connectionFailure(failure("client_too_old"), home),
    /Update the Spook extension/,
  );
});

const link = "https://abc123.ui.nabu.casa/";
const reset = failure("ECONNRESET");
const protocol = (text: string) =>
  Object.assign(new Error("write EPROTO private:" + text), { code: "EPROTO" });
const openSSL = protocol("wrong version number");
const boringSSL = protocol("OPENSSL_internal:WRONG_VERSION_NUMBER");
const handshake = protocol("SSLV3_ALERT_HANDSHAKE_FAILURE");

for (const [address, found, expected] of [
  [link, reset, /^Home Assistant Link does not reach your home\./],
  [link, "guarded", /^Something in front of Home Assistant asks you/],
  [link, "certificate", /client certificate/],
  [link, protocol("TLSV1_ALERT_CERTIFICATE_REQUIRED"), /client certificate/],
  [link, protocol("tlsv13 alert certificate required"), /client certificate/],
  // Before TLS 1.3, a missing certificate is one of the reasons for this.
  [link, handshake, /may ask for a client certificate/],
  [
    link,
    "other_certificate",
    /does not accept the client certificate, or asks for one/,
  ],
  [link, protocol("TLSV1_ALERT_UNKNOWN_CA"), /does not accept the client/],
  [link, protocol("tls alert bad certificate"), /does not accept the client/],
  [link, openSSL, /speak HTTPS\.$/],
  ["https://192.168.1.10:8123/", openSSL, /Try it with http:\/\/\.$/],
  ["https://localhost:8123/", boringSSL, /Try it with http:\/\/\.$/],
  // It can be this, or something else.
  [home, reset, undefined],
  ["https://ui.nabu.casa.example/", reset, undefined],
  ["https://notui.nabu.casa/", reset, undefined],
  [link, "refused", undefined],
] as const)
  test(`${String(found)} at ${address} tells ${expected ? "what is in the way" : "nothing"}`, async () => {
    const probe = async () => {
      if (found instanceof Error) throw found;
      return found;
    };
    const failed = await explaining(probe)(address as Address).then(
      () => undefined,
      (error: Error & { code: string }) => error,
    );
    const problem = failed?.code === "in_the_way" ? failed.message : undefined;
    if (!expected) return assert.equal(problem, undefined);
    assert.match(problem!, expected);
    assert.doesNotMatch(problem!, /private|secret/);

    // The same when it only shows after connecting.
    const { message } = failed!;
    assert.equal(
      await connectionFailure(disconnected, address as Address, probe),
      message,
    );
  });
