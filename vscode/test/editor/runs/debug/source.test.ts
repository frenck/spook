import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../../src/connection/session.ts";
import {
  type DocumentKind,
  Draft,
  parseDraft,
} from "../../../../src/editor/drafts/draft.ts";
import { debugSource } from "../../../../src/editor/runs/debug/source.ts";

const simple = "sequence:\n  - delay: 1\n  - stop: done\n";
const stamp = "2026-12-01T10:00:00.000001Z";
const path = "sequence/0";
const entry = { path, timestamp: stamp };

function host(text = simple, domain: DocumentKind = "script") {
  const home = "https://one.example/";
  const key = "original";
  const ref = { kind: domain, id: domain + ".renamed" };
  const draft = new Draft(home, ref, {
    key,
    snapshot: { text, base: text, revision: "base" },
  });
  const calls: unknown[] = [];
  const response = {
    read: () =>
      ({
        key,
        revision: "base",
        ownership: "managed",
        config: parseDraft(text, domain),
      }) as unknown,
    trace: () =>
      ({
        state: "running",
        domain,
        item_id: key,
        run_id: "run",
        config: parseDraft(text, domain),
        trace: { [path]: [entry] },
      }) as Record<string, unknown>,
  };
  const remote = {
    home,
    address: home,
    client: {
      result: { capabilities: [domain + ".open"] },
      async request(type: string, fields: unknown) {
        calls.push({ type, fields });
        return type === "trace/get" ? response.trace() : response.read();
      },
    },
  } as unknown as Remote;
  return {
    draft,
    remote,
    calls,
    response,
    attach: () => debugSource(remote, draft, text),
  };
}

test("map only action rows under nested script steps with original one-based CRLF lines", async () => {
  const h = host(
    `alias: Hall
sequence:
  - if:
      - condition: state
        entity_id: light.hall
        state: "on"
    then:
      - repeat:
          count: 2
          sequence:
            - delay: 1
    else:
      - sequence:
          - action: script.other
            data:
              sequence: [{action: ignored.data}]
  - choose:
      - conditions: []
        sequence:
          - stop: Done
    default:
      - delay: 2
`.replaceAll("\n", "\r\n"),
  );
  const source = await h.attach();
  assert.ok(source);
  assert.equal(source.domain, "script");
  assert.equal(source.key, "original");
  assert.deepEqual(
    [...source.paths],
    [
      ["sequence/0", 3],
      ["sequence/0/then/0", 8],
      ["sequence/0/then/0/repeat/sequence/0", 11],
      ["sequence/0/else/0", 13],
      ["sequence/0/else/0/sequence/0", 14],
      ["sequence/1", 17],
      ["sequence/1/choose/0/sequence/0", 20],
      ["sequence/1/default/0", 22],
    ],
  );
  assert.deepEqual(h.calls, [
    {
      type: "spook/editor/open_script",
      fields: { entity_id: "script.renamed" },
    },
  ]);
});

test("a branch that is still empty has no steps, and stops nothing", async () => {
  const h = host(`sequence:
  - if: "{{ true }}"
    then:
      - delay: 1
    else:
  - choose:
      - conditions: "{{ true }}"
        sequence:
    default:
  - choose:
  - stop: Done
`);
  const source = await h.attach();
  assert.deepEqual(
    [...(source?.paths ?? [])],
    [
      ["sequence/0", 2],
      ["sequence/0/then/0", 4],
      ["sequence/1", 6],
      ["sequence/2", 10],
      ["sequence/3", 11],
    ],
  );
});

test("automation actions support both stored spellings and verify the separate trace id", async () => {
  for (const key of ["actions", "action"]) {
    const h = host(
      `triggers: []\nconditions: []\n${key}:\n  delay: 1\n`,
      "automation",
    );
    const source = await h.attach();
    assert.ok(source);
    assert.deepEqual([...source.paths], [["action/0", 4]]);
    const body = h.response.trace();
    const config = { ...(body.config as object), id: "original" };
    h.response.trace = () => ({
      ...body,
      config,
      trace: { "action/0": [{ ...entry, path: "action/0" }] },
    });
    assert.deepEqual(await source.inspect("run", "action/0"), {
      current: [],
      earlier: [],
    });
    config.id = "another";
    assert.equal(await source.inspect("run", "action/0"), undefined);
  }
});

test("skip unsupported, untrusted or dirty sources before any request", async () => {
  for (const text of [
    "sequence: [",
    "sequence: []",
    "sequence: [{delay: 1}, {delay: 2}]",
    "use_blueprint: {path: sample.yaml}\n" + simple,
    "trace: {stored_traces: 0}\n" + simple,
    "sequence:\n  - parallel: [{delay: 1}]",
    "sequence:\n  - delay: !secret timer",
  ]) {
    const h = host(text);
    assert.equal(await h.attach(), undefined, text);
    assert.deepEqual(h.calls, []);
  }
  const dashboard = host("views: []", "dashboard");
  assert.equal(await dashboard.attach(), undefined);
  assert.deepEqual(dashboard.calls, []);
  const h = host();
  assert.equal(
    await debugSource(h.remote, h.draft, simple + "# edited"),
    undefined,
  );
  h.draft.text = simple + "# staged";
  assert.equal(await debugSource(h.remote, h.draft, h.draft.text), undefined);
  h.draft.text = simple;
  h.remote.home = "https://elsewhere.example/";
  assert.equal(await h.attach(), undefined);
  h.remote.home = h.draft.home;
  h.draft.markUnavailable("replaced");
  assert.equal(await h.attach(), undefined);
  assert.deepEqual(h.calls, []);
});

test("replacement, saved changes, unsupported homes and edits during the read block attaching", async () => {
  for (const change of [
    { key: "replacement" },
    { revision: "different" },
    { ownership: "file" },
    { config: { sequence: [] } },
  ]) {
    const h = host();
    const original = h.response.read();
    h.response.read = () => ({ ...(original as object), ...change });
    assert.equal(await h.attach(), undefined);
  }
  const h = host();
  const read = h.response.read;
  h.response.read = () => {
    h.draft.text += " ";
    return read();
  };
  assert.equal(await h.attach(), undefined);
  const older = host();
  older.remote.client.result.capabilities = [];
  assert.equal(await older.attach(), undefined);
  assert.deepEqual(older.calls, []);
});

test("separate the paused visit from earlier changes even when last_step points elsewhere", async () => {
  const h = host();
  const body = h.response.trace();
  h.response.trace = () => ({
    ...body,
    last_step: "sequence/1",
    trace: {
      [path]: [
        {
          ...entry,
          changed_variables: { count: 1, note: "never", secret_code: 77331 },
        },
        {
          path,
          timestamp: "2026-12-01T10:00:00.000003Z",
          changed_variables: {
            count: 3,
            ready: true,
            token: "never",
            custom: 12345,
            note: "never",
            response: { secret: "never" },
            this: { state: "never" },
          },
        },
      ],
      "sequence/1": [
        {
          path: "sequence/1",
          timestamp: "2026-12-01T10:00:00.000002Z",
          changed_variables: { level: 9 },
        },
      ],
    },
  });
  const source = await h.attach();
  assert.ok(source);
  assert.deepEqual(await source.inspect("run", path), {
    current: [
      { name: "count", value: "3" },
      { name: "ready", value: "true" },
      { name: "custom", value: "Number hidden" },
      { name: "note", value: "Text hidden" },
      { name: "response", value: "1 field" },
      { name: "Hidden variables", value: "1" },
    ],
    earlier: [
      {
        path: "sequence/1",
        line: 3,
        variables: [{ name: "level", value: "9" }],
      },
      {
        path,
        line: 2,
        variables: [
          { name: "count", value: "1" },
          { name: "note", value: "Text hidden" },
          { name: "Hidden variables", value: "1" },
        ],
      },
    ],
  });
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.calls[1], {
    type: "trace/get",
    fields: { domain: "script", item_id: "original", run_id: "run" },
  });
  assert.equal(await source.inspect("run", "sequence/1"), undefined);
});

test("keep the last 20 repeat visits with changes, skipping unmapped and empty visits", async () => {
  const h = host(`sequence:
  - repeat:
      count: 24
      sequence:
        - delay: 1
`);
  const body = h.response.trace();
  const nested = "sequence/0/repeat/sequence/0";
  const visits = Array.from({ length: 24 }, (_, count) => ({
    path: nested,
    timestamp: `2026-12-01T10:00:${String(count).padStart(2, "0")}Z`,
    changed_variables: count < 22 ? { count } : {},
  }));
  const unmapped = "sequence/0/repeat/while/0";
  h.response.trace = () => ({
    ...body,
    trace: {
      [nested]: visits,
      [unmapped]: [
        {
          path: unmapped,
          timestamp: "2026-12-01T10:00:22.5Z",
          changed_variables: { level: 99 },
        },
      ],
    },
  });
  const source = await h.attach();
  assert.ok(source);
  assert.deepEqual(await source.inspect("run", nested), {
    current: [],
    earlier: Array.from({ length: 20 }, (_, i) => ({
      path: nested,
      line: 5,
      variables: [{ name: "count", value: String(21 - i) }],
    })),
  });
});

test("omit earlier changes with tied timestamps across actions without losing the pause", async () => {
  const h = host();
  const body = h.response.trace();
  const earlier = { ...entry, changed_variables: { count: 10 } };
  h.response.trace = () => ({
    ...body,
    trace: {
      [path]: [
        earlier,
        {
          ...entry,
          timestamp: "2026-12-01T10:00:01Z",
          changed_variables: { count: 11 },
        },
      ],
      "sequence/1": [{ ...earlier, path: "sequence/1" }],
    },
  });
  const source = await h.attach();
  assert.ok(source);
  assert.deepEqual(await source.inspect("run", path), {
    current: [{ name: "count", value: "11" }],
    earlier: [],
  });
});

test("refuse stale, completed, mismatched and ambiguous pauses", async () => {
  const h = host();
  const source = await h.attach();
  assert.ok(source);
  assert.equal(await source.inspect("run", "condition/0"), undefined);
  assert.equal(await source.inspect("", path), undefined);
  assert.equal(h.calls.length, 1);
  const body = h.response.trace();
  for (const change of [
    { state: "stopped" },
    { domain: "automation" },
    { item_id: "other" },
    { run_id: "other" },
    { config: { sequence: [] } },
    { blueprint_inputs: {} },
    { trace: {} },
    { trace: { [path]: [entry, entry] } },
    { trace: { [path]: [{ ...entry, result: { enabled: false } }] } },
    { trace: { [path]: [{ ...entry, timestamp: "invalid" }] } },
  ]) {
    h.response.trace = () => ({ ...body, ...change });
    assert.equal(await source.inspect("run", path), undefined);
  }
  h.response.trace = () => {
    throw new Error("private");
  };
  assert.equal(await source.inspect("run", path), undefined);
  h.response.trace = () => {
    h.draft.revision = "next";
    return body;
  };
  assert.equal(await source.inspect("run", path), undefined);
});

test("parallel shorthand and explicit sequences verify independent paused visits", async () => {
  const h = host(
    "sequence:\n  - parallel:\n      - delay: 1\n      - sequence:\n          - delay: 2\n",
  );
  const source = await h.attach();
  assert.ok(source);
  const a = "sequence/0/parallel/0/sequence/0";
  const b = "sequence/0/parallel/1/sequence/0";
  assert.deepEqual(
    [...source.paths],
    [
      [path, 2],
      [a, 3],
      [b, 5],
    ],
  );
  const body = h.response.trace();
  h.response.trace = () => ({
    ...body,
    trace: {
      [a]: [{ ...entry, path: a }],
      [b]: [{ path: b, timestamp: "2026-12-01T10:00:01Z" }],
    },
  });
  assert.ok(await source.inspect("run", a));
  assert.ok(await source.inspect("run", b));
  const later = h.response.trace();
  h.response.trace = () => ({
    ...later,
    trace: {
      ...(later.trace as object),
      "sequence/1": [{ path: "sequence/1", timestamp: "2026-12-01T10:00:02Z" }],
    },
  });
  assert.equal(await source.inspect("run", a), undefined);
});
