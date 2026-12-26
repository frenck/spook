import assert from "node:assert/strict";
import test from "node:test";

import { loadDiagnostics } from "../../../src/editor/diagnostics/diagnostics-data.ts";
import { issues, logs, manifests, translations } from "./fixtures.ts";

type Request = [string, Record<string, unknown> | undefined];

function client(answers: Record<string, () => unknown>, calls: Request[] = []) {
  return {
    async request<T>(type: string, fields?: Record<string, unknown>) {
      calls.push([type, fields]);
      const answer = answers[type];
      if (!answer)
        throw Object.assign(new Error("nope"), { code: "unknown_command" });
      return answer() as T;
    },
  };
}

test("repairs and logs load side by side, with translations for the issue domains only", async () => {
  const calls: Request[] = [];
  const snapshot = await loadDiagnostics(
    client(
      {
        "repairs/list_issues": () => issues,
        "system_log/list": () => logs,
        "manifest/list": () => manifests,
        "frontend/get_translations": () => translations,
      },
      calls,
    ),
    "pt-br",
  );
  assert.equal(snapshot.repairs.status, "ready");
  assert.equal(snapshot.logs.status, "ready");
  assert.equal(
    snapshot.repairs.status === "ready" && snapshot.repairs.items[1].title,
    "Hue bridge unreachable",
  );
  assert.deepEqual(
    calls.find(([type]) => type === "frontend/get_translations"),
    [
      "frontend/get_translations",
      {
        language: "pt-BR",
        category: "issues",
        integration: ["zha", "hue", "mqtt"],
      },
    ],
  );
  // Nothing here may change a home.
  assert.deepEqual(calls.map(([type]) => type).sort(), [
    "frontend/get_translations",
    "manifest/list",
    "repairs/list_issues",
    "system_log/list",
  ]);
});

test("a failing half is unavailable while the other half still loads", async () => {
  const snapshot = await loadDiagnostics(
    client({ "system_log/list": () => logs }),
    "en",
  );
  assert.deepEqual(snapshot.repairs, {
    status: "unavailable",
    reason: "Repairs is not available on this home.",
  });
  assert.equal(snapshot.logs.status, "ready");
});

test("missing translations only cost the nice titles", async () => {
  const snapshot = await loadDiagnostics(
    client({
      "repairs/list_issues": () => issues,
      "system_log/list": () => [],
    }),
    "en",
  );
  assert.equal(snapshot.repairs.status, "ready");
  assert.equal(
    snapshot.repairs.status === "ready" && snapshot.repairs.items[0].title,
    "Deprecated yaml",
  );
});

test("error codes are explained without echoing Home Assistant's message", async () => {
  const failing = (code?: string) => () => {
    throw Object.assign(new Error("secret detail token=abc"), { code });
  };
  const reasons = async (code?: string) => {
    const { logs: section } = await loadDiagnostics(
      client({
        "repairs/list_issues": () => issues,
        "system_log/list": failing(code),
      }),
      "en",
    );
    return section.status === "unavailable" ? section.reason : undefined;
  };
  assert.equal(
    await reasons("unauthorized"),
    "Sign in with an administrator account to see logs.",
  );
  assert.equal(
    await reasons("timeout"),
    "Home Assistant did not respond in time.",
  );
  assert.equal(
    await reasons("disconnected"),
    "Disconnected from Home Assistant.",
  );
  assert.equal(await reasons("whatever"), "Could not load logs.");
  assert.equal(await reasons(), "Could not load logs.");
});

test("unexpected shapes are unavailable, not empty", async () => {
  const snapshot = await loadDiagnostics(
    client({
      "repairs/list_issues": () => ({ unexpected: true }),
      "system_log/list": () => ({ not: "a list" }),
    }),
    "en",
  );
  assert.equal(snapshot.repairs.status, "unavailable");
  assert.equal(snapshot.logs.status, "unavailable");
});
