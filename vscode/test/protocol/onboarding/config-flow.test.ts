import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { Address } from "../../../src/connection/home.ts";
import {
  configure,
  flowRequests,
} from "../../../src/protocol/onboarding/config-flow.ts";

const home = "https://example.org/home/" as Address;
const url = home + "api/config/config_entries/flow";
const flow = { flow_id: "a".repeat(32), handler: "spook" };
const resource = url + "/" + flow.flow_id;
const form = {
  ...flow,
  type: "form",
  step_id: "user",
  data_schema: [],
  errors: null,
};
const requests = flowRequests(home, () => "secret");
const created = { ...flow, type: "create_entry", result: { domain: "spook" } };

function server(t: TestContext, ...responses: object[]) {
  const calls: Request[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (input: string, init: RequestInit) => {
      calls.push(new Request(input, init));
      const reply = responses.shift();
      if (reply instanceof Error) throw reply;
      return reply instanceof Response ? reply : Response.json(reply ?? {});
    },
  );
  return calls;
}

test("accept a Home Assistant ULID flow ID", async (t) => {
  const flow_id = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
  const calls = server(t, { ...form, flow_id }, { ...created, flow_id });
  assert.equal(
    await configure(requests, async () => true, new AbortController().signal),
    "created",
  );
  assert.equal(calls[1].url, url + "/" + flow_id);
});

test("only submit the empty Spook form after approval", async (t) => {
  const calls = server(t, form, created);
  let count;
  const result = await configure(
    requests,
    async () => {
      count = calls.length;
      return true;
    },
    new AbortController().signal,
  );
  assert.equal(result, "created");
  assert.equal(count, 1);
  assert.deepEqual(
    calls.map((request) => request.url),
    [url, resource],
  );
  assert.deepEqual(await calls[0].json(), { handler: "spook" });
  assert.deepEqual(await calls[1].json(), {});
  for (const request of calls) {
    assert.equal(request.method, "POST");
    assert.equal(request.headers.get("authorization"), "Bearer secret");
    assert.equal(request.redirect, "error");
    assert.equal(request.credentials, "omit");
  }
});

for (const reason of ["decline", "disconnect"]) {
  test(reason + " cancels the owned flow", async (t) => {
    const calls = server(t, form);
    const controller = new AbortController();
    const approve = async () => {
      if (reason === "decline") return false;
      controller.abort();
      return new Promise<boolean>(() => {});
    };
    assert.equal(
      await configure(requests, approve, controller.signal),
      "cancelled",
    );
    assert.deepEqual(
      calls.map((request) => request.method),
      ["POST", "DELETE"],
    );
    assert.equal(calls[1].url, resource);
    assert.equal(calls[1].redirect, "error");
    assert.equal(calls[1].signal.aborted, false);
  });
}

for (const [description, reply, owned] of [
  [
    "disabled entry",
    { ...flow, type: "menu", step_id: "already_configured" },
    true,
  ],
  ["unexpected step", { ...form, step_id: "enable_existing" }, true],
  ["new fields", { ...form, data_schema: [{ name: "option" }] }, true],
  ["form error", { ...form, errors: { base: "unexpected" } }, true],
  ["foreign handler", { ...form, handler: "other" }, false],
  ["overflowing ULID", { ...form, flow_id: "8".repeat(26) }, false],
  ["invalid ULID character", { ...form, flow_id: "0" + "I".repeat(25) }, false],
  ["invalid ID", { ...form, flow_id: "../other" }, false],
  [
    "already configured",
    { ...flow, type: "abort", reason: "already_spooked" },
    false,
  ],
  ["redirect", Response.redirect("https://other.invalid"), false],
  ["network failure", new Error("secret"), false],
] as const) {
  test("stop before approval for " + description, async (t) => {
    const calls = server(t, reply);
    const approve = t.mock.fn(async () => true);
    assert.equal(
      await configure(requests, approve, new AbortController().signal),
      "manual",
    );
    assert.equal(approve.mock.callCount(), 0);
    assert.deepEqual(
      calls.map((request) => request.method),
      owned ? ["POST", "DELETE"] : ["POST"],
    );
  });
}

test("reject creation responses for a different entry", async (t) => {
  server(t, form, { ...created, result: { domain: "other" } });
  assert.equal(
    await configure(requests, async () => true, new AbortController().signal),
    "manual",
  );
});

test("without a credential nothing is sent", async (t) => {
  const calls = server(t, form);
  const approve = t.mock.fn(async () => true);
  assert.equal(
    await configure(
      flowRequests(home, () => undefined),
      approve,
      new AbortController().signal,
    ),
    "manual",
  );
  assert.equal(approve.mock.callCount(), 0);
  assert.deepEqual(calls, []);
});
