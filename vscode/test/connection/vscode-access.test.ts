import assert from "node:assert/strict";
import test from "node:test";

import { connectionFailure } from "../../src/connection/diagnosis.ts";
import { type Address, studioHome } from "../../src/connection/home.ts";
import {
  asksSignIn,
  endsSignIn,
  needsTelling,
  passes,
  saysGoodbye,
} from "../../src/connection/reasons.ts";
import { Reconnect } from "../../src/connection/reconnect.ts";
import { editorError } from "../../src/protocol/client.ts";
import { check, type Contract } from "../../src/protocol/compatibility.ts";

// Where VS Code may connect from is a setting of the home, in Spook's panel.
// The handshake refuses with one of these.
const refusals = ["vscode_access_nowhere", "vscode_access_home_network"];

const home = "https://home.example/" as Address;
const contract: Contract = {
  protocol_min: 1,
  protocol_max: 1,
  homeassistant_min: "2026.12.1",
};
const refused = (code: string) => ({
  success: false,
  error: { code, message: "private data" },
});

test("the handshake says why the home does not take VS Code", () => {
  for (const code of refusals)
    assert.deepEqual(check("2026.12.1", contract, refused(code)), {
      reason: code,
    });
});

test("the person hears why, with where to change it, and no sign-in", async () => {
  for (const code of refusals) {
    assert.equal(needsTelling(code), true, code);
    assert.equal(asksSignIn(code), false, code);
    assert.equal(endsSignIn(code), false, code);
    // The home stays: after the setting changes, Reconnect is all it takes.
    assert.equal(saysGoodbye(code), false, code);
    assert.equal(passes(code), false, code);

    for (const address of [home, studioHome]) {
      const message = await connectionFailure(editorError(code), address);
      assert.match(message, /Spook’s panel in Home Assistant, under Settings/);
      assert.doesNotMatch(message, /[Ss]ign in|private data/);
    }
  }
  assert.match(
    await connectionFailure(editorError("vscode_access_nowhere"), home),
    /does not accept VS Code/,
  );
  assert.match(
    await connectionFailure(editorError("vscode_access_home_network"), home),
    /only accepts VS Code from its own network/,
  );
});

test("a change of the setting while connected ends in one refusal, not a loop", async () => {
  for (const code of refusals) {
    // The home hangs up, the extension tries again, and hears why.
    const pauses: number[] = [];
    const retry = new Reconnect(async (ms) => void pauses.push(ms));
    let calls = 0;
    const stopped: (Error | undefined)[] = [];
    await retry.run(
      true,
      async () => {
        if (++calls === 1) throw editorError("disconnected");
        throw editorError(code);
      },
      { stopped: (error) => void stopped.push(error) },
    );
    assert.equal(calls, 2, code);
    assert.equal(pauses.length, 1, code);
    assert.equal((stopped[0] as Error & { code?: string })?.code, code);
  }
});

// Spook for VS Code 6.2.0 has the same `check`, reasons and retry as this one
// for a code it does not know. It stops, and says to check the logs of Home
// Assistant, where Spook writes why.
test("an extension that does not know the refusal stops and says to check the logs", async () => {
  const unknown = "a_refusal_of_a_later_spook";
  const result = check("2026.12.1", contract, refused(unknown));
  assert.deepEqual(result, { reason: "error" });

  const retry = new Reconnect(async () => {
    throw new Error("unexpected retry");
  });
  let calls = 0;
  await retry.run(true, async () => {
    calls++;
    throw editorError(result.reason);
  });
  assert.equal(calls, 1);
  assert.equal(asksSignIn("error"), false);
  assert.match(
    await connectionFailure(editorError(result.reason), home),
    /Check its logs/,
  );
});
