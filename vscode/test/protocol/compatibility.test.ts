import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  check,
  type Contract,
  request,
} from "../../src/protocol/compatibility.ts";

type Fixture = {
  name: string;
  homeassistant: string;
  protocol_min: number;
  protocol_max: number;
  admin: boolean;
  reason: string | null;
  protocol: number | null;
};

const contract: Contract = {
  protocol_min: 1,
  protocol_max: 1,
  homeassistant_min: "2026.12.1",
};
function reply(fields: Record<string, unknown> = {}) {
  return {
    success: true,
    result: {
      ...contract,
      version: "1.0.0",
      protocol: 1,
      reason: null,
      capabilities: [],
      ...fields,
    },
  };
}

const fixtures: Fixture[] = JSON.parse(
  readFileSync(
    new URL("../../../tests/fixtures/editor.json", import.meta.url),
    "utf-8",
  ),
);

test("request returns correct message structure", () => {
  const contract: Contract = {
    protocol_min: 1,
    protocol_max: 1,
    homeassistant_min: "2026.12.1",
  };
  assert.deepEqual(request("1.0.0", contract), {
    type: "spook/editor/compatibility",
    version: "1.0.0",
    protocol_min: 1,
    protocol_max: 1,
  });
});

test("request carries the full protocol range from contract", () => {
  const contract: Contract = {
    protocol_min: 2,
    protocol_max: 5,
    homeassistant_min: "2026.1.0",
  };
  const r = request("2.0.0", contract);
  assert.equal(r.protocol_min, 2);
  assert.equal(r.protocol_max, 5);
  assert.equal(r.type, "spook/editor/compatibility");
});

for (const fixture of fixtures) {
  test(`fixture: ${fixture.name}`, () => {
    const client = {
      ...contract,
      protocol_min: fixture.protocol_min,
      protocol_max: fixture.protocol_max,
    };
    const response = fixture.admin
      ? reply({ protocol: fixture.protocol, reason: fixture.reason })
      : { success: false, error: { code: "unauthorized" } };
    const result = check(fixture.homeassistant, client, response);
    assert.equal(result.reason, fixture.reason);
    if (result.reason === null) assert.equal(result.protocol, fixture.protocol);
  });
}

function evaluate(response: unknown) {
  return check("2026.12.1", contract, response);
}

test("a future integration can require a newer client", () => {
  assert.equal(
    evaluate(
      reply({
        protocol_min: 2,
        protocol_max: 2,
        protocol: null,
        reason: "client_too_old",
      }),
    ).reason,
    "client_too_old",
  );
});

test("distinguish missing commands from other failures", () => {
  for (const code of ["unknown_command", "not_loaded"])
    assert.equal(
      evaluate({ success: false, error: { code } }).reason,
      "unknown_command",
    );
  for (const error of [undefined, { code: "other" }]) {
    assert.equal(evaluate({ success: false, error }).reason, "error");
  }
});

test("reject malformed envelopes", () => {
  for (const value of [null, "string", 42, true, [], { success: true }]) {
    assert.equal(evaluate(value).reason, "invalid_response");
  }
});

for (const fields of [
  { version: 123 },
  { version: "" },
  { capabilities: "bad" },
  { capabilities: ["read", 1] },
  { protocol: null },
  { protocol: 2 },
  { protocol_min: 0 },
  { protocol_max: 1.5 },
  { protocol_min: 2, protocol_max: 2 },
  { protocol_min: 2, protocol_max: 1 },
  { homeassistant_min: "invalid" },
  { reason: "unexpected" },
  { reason: "client_too_old" },
]) {
  test(`reject inconsistent response ${JSON.stringify(fields)}`, () => {
    assert.equal(evaluate(reply(fields)).reason, "invalid_response");
  });
}

test("require the highest protocol in both ranges", () => {
  const client = { ...contract, protocol_max: 3 };
  for (const protocol of [1, 1.5, 2, 3]) {
    const result = check(
      "2026.12.1",
      client,
      reply({ protocol_max: 2, protocol }),
    );
    assert.equal(result.reason, protocol === 2 ? null : "invalid_response");
  }
});

test("enforce both Home Assistant requirements independently", () => {
  assert.equal(
    evaluate(reply({ homeassistant_min: "2027.1.0" })).reason,
    "home_assistant_too_old",
  );
  const olderServer = reply({ homeassistant_min: "2026.11.0" });
  for (const version of ["2026.12.1b0", "2026.12.1.dev20261201", "bad"]) {
    assert.equal(
      check(version, contract, olderServer).reason,
      "home_assistant_too_old",
    );
  }
  assert.equal(check("2026.12.2b0", contract, olderServer).reason, null);
});

test("different release versions can share capabilities", () => {
  const result = evaluate(reply({ capabilities: ["read", "validate"] }));
  assert.deepEqual(result, {
    reason: null,
    version: "1.0.0",
    protocol: 1,
    capabilities: ["read", "validate"],
  });
});

test("an upgrade uses the stricter Home Assistant requirement even when the server refuses negotiation", () => {
  for (const minimum of ["2026.11.0", "2027.1.0"]) {
    for (const denial of [true, false]) {
      const result = check(
        "2026.10.0",
        contract,
        reply({
          homeassistant_min: minimum,
          ...(denial && { protocol: null, reason: "home_assistant_too_old" }),
        }),
      );
      assert.deepEqual(result, {
        reason: "home_assistant_too_old",
        minimum: minimum === "2026.11.0" ? contract.homeassistant_min : minimum,
      });
    }
  }
});
