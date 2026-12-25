import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../src/connection/session.ts";
import { validationLocations } from "../../../src/editor/navigation/yaml-path.ts";
import {
  NotLoaded,
  validateDraft,
} from "../../../src/editor/validation/validation.ts";

const draft = {
  home: "https://one.test",
  kind: "script" as const,
  key: "hidden_key",
  isNew: false,
};
const text =
  "alias: 💡\r\nsequence:\r\n  - delay: {hours: bad}\r\n  - service: light.turn_on\r\n";
const issue = {
  path: ["sequence", 0, "delay", "hours"],
  code: "invalid_config",
  severity: "error",
  message: "expected integer",
};
function home(result: unknown, key: string | undefined = draft.key) {
  return {
    home: draft.home,
    address: draft.home,
    client: {
      result: { capabilities: ["editor.validate"] },
      async request(type: string, payload: unknown) {
        assert.equal(type, "spook/editor/validate");
        assert.deepEqual(payload, {
          kind: "script",
          ...(key && { key }),
          config: {
            alias: "💡",
            sequence: [
              { delay: { hours: "bad" } },
              { service: "light.turn_on" },
            ],
          },
        });
        return result;
      },
    },
  } as unknown as Remote;
}
test("validation sends structured config without a write, maps errors to values and lint to keys", async () => {
  const lint = {
    ...issue,
    path: ["sequence", 1, "service"],
    severity: "info",
    code: "service_renamed",
  };
  const result = await validateDraft(
    home({ issues: [issue, lint], truncated: true }),
    draft,
    text,
  );
  assert.equal(result.truncated, true);
  assert.deepEqual(
    result.findings.map(({ span }) => text.slice(span.start, span.end)),
    ["bad", "service"],
  );
});
test("a new draft is checked without the key Spook made up for it", async () => {
  const fresh = { ...draft, key: "new:4f0c", isNew: true };
  const { findings } = await validateDraft(
    home({ issues: [], truncated: false }, ""),
    fresh,
    text,
  );
  assert.deepEqual(findings, []);
});
test("missing required fields locate the owning mapping or list entry", () => {
  const locate = validationLocations(text);
  for (const [path, expected] of [
    [["sequence", 0, "delay", "minutes"], "delay"],
    [["sequence", 1, "data"], "-"],
    [["sequence", 3], "sequence"],
    [["no"], "a"],
  ] as const) {
    const { exact, span } = locate([...path]);
    assert.equal(exact, false);
    assert.equal(text.slice(span.start, span.end), expected);
  }
  const other = 'fields: {"a.b": {name: ""}}';
  const { span } = validationLocations(other)(["fields", "a.b", "name"]);
  assert.equal(other.slice(span.start, span.end), '""');
});
test("malformed replies never count as a clean check", async () => {
  for (const bad of [
    { path: [-1] },
    { path: [{}] },
    { path: [1.1] },
    { severity: "pass" },
    { code: "" },
    { message: 42 },
  ]) {
    await assert.rejects(
      validateDraft(
        home({ issues: [{ ...issue, ...bad }], truncated: false }),
        draft,
        text,
      ),
      /invalid draft/,
    );
  }
  for (const raw of [
    null,
    {},
    { issues: [] },
    { issues: Array(101).fill(issue), truncated: false },
  ])
    await assert.rejects(
      validateDraft(home(raw), draft, text),
      /invalid draft/,
    );
});
test("do not send drafts across homes, without capability or with broken YAML", async () => {
  const remote = home({ issues: [], truncated: false });
  let calls = 0;
  remote.client.request = async () => {
    calls++;
    throw Error("unexpected request");
  };
  await assert.rejects(
    validateDraft(remote, { ...draft, home: "https://other.test" }, text),
    /owns/,
  );
  await assert.rejects(validateDraft(remote, draft, "["));
  remote.client.result.capabilities = [];
  await assert.rejects(validateDraft(remote, draft, text), /newer Spook/);
  assert.equal(calls, 0);
});

test("a home that has to install something first is not a clean check", async () => {
  await assert.rejects(
    validateDraft(
      home({ not_loaded: [{ domain: "hue", name: "Philips Hue" }] }),
      draft,
      text,
    ),
    (error) =>
      error instanceof NotLoaded && error.needed[0].name === "Philips Hue",
  );
  for (const not_loaded of [[], "hue", [{ domain: "hue" }]])
    await assert.rejects(
      validateDraft(home({ not_loaded }), draft, text),
      /invalid draft validation result/,
    );
});
