import { useDutch } from "../../dutch.ts";
import assert from "node:assert/strict";
import test from "node:test";
import type { Remote } from "../../../src/connection/session.ts";
import {
  savedFiles,
  searchFiles,
  deletionImpact,
  type SearchFile,
} from "../../../src/editor/search/home-search.ts";

const script = {
  kind: "script",
  id: "script.wake",
  key: "wake",
  revision: "one",
  config: { sequence: [{ action: "script.wake" }] },
};
const automation = {
  kind: "automation",
  id: "automation.start",
  key: "wake",
  revision: "two",
  config: { actions: [{ action: "script.wake" }] },
};
function remote(files: unknown[], truncated = false) {
  return {
    client: {
      result: { capabilities: ["editor.search"] },
      async request(type: string, fields: unknown) {
        assert.equal(type, "spook/editor/search");
        assert.deepEqual(fields, { query: "script.wake" });
        return { files, truncated };
      },
    },
  } as unknown as Remote;
}

test("open edits replace saved mentions and add matches from other buffers", async () => {
  const saved = await savedFiles(remote([script, automation]), "script.wake");
  const dashboard: SearchFile = {
    ref: { kind: "dashboard", id: "my-home" },
    key: "my-home",
    text: "entity: script.wake",
  };
  const result = searchFiles(
    saved,
    [{ ...saved.files[0], text: "sequence: []" }, dashboard],
    "script.wake",
    "reference",
  );
  assert.deepEqual(
    result.hits.map((hit) => hit.file.ref.id),
    ["automation.start", "my-home"],
  );
  assert.equal(result.truncated, false);
});
test("reject bad results, duplicate identities and missing capabilities", async () => {
  for (const files of [
    [script, script],
    [{ ...script, config: [] }],
    [{ ...script, id: "script.a/../b" }],
    [{ ...script, revision: null }],
  ]) {
    await assert.rejects(savedFiles(remote(files), "script.wake"));
  }
  const old = remote([]);
  old.client.result.capabilities = [];
  await assert.rejects(savedFiles(old, "script.wake"), /newer Spook/);
  for (const query of ["", "   ", "multiple\nlines", "a".repeat(201)])
    await assert.rejects(savedFiles(remote([]), query), /200/);
});
test("server and editor caps both indicate partial results, exact fits stay complete", async () => {
  const all = await savedFiles(remote([script, automation]), "script.wake");
  assert.equal(searchFiles(all, [], "script.wake", "text", 2).truncated, false);
  assert.equal(searchFiles(all, [], "script.wake", "text", 1).truncated, true);
  assert.equal(
    searchFiles({ ...all, truncated: true }, [], "none", "text").truncated,
    true,
  );
});
test("deletion checks saved references, excluding only the exact target", async () => {
  const impact = await deletionImpact(
    remote([script, automation], true),
    { kind: "script", id: "script.wake" },
    "wake",
  );
  assert.deepEqual(
    impact.result.hits.map((hit) => hit.file.ref.id),
    ["automation.start"],
  );
  assert.match(impact.detail, /automation.start/);
  assert.match(impact.detail, /partial/);
});
test("deletion finds who calls a renamed script by its key", async () => {
  const files = [
    { ...automation, id: "automation.direct", key: "direct" },
    {
      ...automation,
      id: "automation.both",
      key: "both",
      config: {
        actions: [
          { action: "script.wake" },
          { action: "script.turn_on", target: { entity_id: "script.morning" } },
        ],
      },
    },
    {
      ...automation,
      id: "automation.other_script",
      key: "other",
      config: { actions: [{ action: "script.morning" }] },
    },
    { ...script, id: "script.morning" },
  ];
  const home = {
    client: {
      result: { capabilities: ["editor.search"] },
      // The home only looks for the text it gets.
      request: async (_type: string, { query }: { query: string }) => ({
        files: files.filter(({ config }) =>
          JSON.stringify(config).includes(query),
        ),
        truncated: query === "script.wake",
      }),
    },
  } as unknown as Remote;
  const ref = { kind: "script", id: "script.morning" } as const;

  const impact = await deletionImpact(home, ref, "wake");
  assert.deepEqual(
    impact.result.hits.map(({ file, match }) => [
      file.ref.id,
      match.end - match.start,
    ]),
    [
      ["automation.both", "script.wake".length],
      ["automation.both", "script.morning".length],
      ["automation.direct", "script.wake".length],
    ],
  );
  assert.match(impact.detail, /Results are partial/);

  const { request } = home.client;
  home.client.request = (async (type: string, fields: { query: string }) => {
    if (fields.query === "script.wake") throw new Error("busy");
    return request(type, fields);
  }) as typeof request;
  await assert.rejects(deletionImpact(home, ref, "wake"), /busy/);
});

test("dashboard links match a complete path segment", () => {
  const file: SearchFile = {
    ref: { kind: "dashboard", id: "other" },
    key: "other",
    text: "path: /my-home-lab/3\nurl: /my-home/2\nurl: /my-home?x=3",
  };
  const result = searchFiles(
    { files: [file], truncated: false },
    [],
    "/my-home",
    "dashboard",
  );
  assert.deepEqual(
    result.hits.map((hit) => hit.match.line),
    [1, 2],
  );
});

test("script references distinguish action keys from renamed entity IDs and preserve exact spans", () => {
  const file: SearchFile = {
    ref: { kind: "automation", id: "automation.dawn" },
    key: "dawn",
    text: `actions:
  - action: script.morning
  - if: []
    then:
      - service: 'script.wake'
      - action: script.turn_on
        target: {entity_id: [script.wake, script.morning]}
      - action: notify.send_message
        data: {message: "script.wake", action: script.wake}
  - action: "{{ states('script.morning') }}"`.replaceAll("\n", "\r\n"),
  };
  const lookup = (action?: string | null, limit = 500) =>
    searchFiles(
      { files: [file], truncated: false },
      [],
      "script.morning",
      "reference",
      limit,
      action,
    );
  const hits = lookup("script.wake");
  assert.deepEqual(
    hits.hits.map(({ match: { line, start, end } }) => [
      line,
      file.text.split("\r\n")[line].slice(start, end),
    ]),
    [
      [4, "script.wake"],
      [6, "script.morning"],
      [9, "script.morning"],
    ],
  );
  assert.deepEqual(
    lookup(null).hits.map(({ match }) => match.line),
    [6, 9],
  );
  assert.deepEqual(lookup("script.morning"), lookup());
  assert.equal(lookup("script.wake", 3).truncated, false);
  assert.equal(lookup("script.wake", 2).truncated, true);
  assert.equal(lookup(null, 1).hits[0].match.line, 6);
  assert.equal(lookup(null, 1).truncated, true);
});

test("script search overlays dashboard gestures and keeps unrelated text matches literal", () => {
  const dashboard: SearchFile = {
    ref: { kind: "dashboard", id: "home" },
    key: "home",
    text: `views:
  - cards:
      - type: button
        entity: script.wake
        tap_action: {action: perform-action, perform_action: "script.wake"}
        hold_action: {action: call-service, service: script.wake}
        double_tap_action: {action: perform-action, perform_action: script.morning}
      - type: custom:test
        tap_action: {action: perform-action, perform_action: script.wake}`,
  };
  const saved = { files: [dashboard], truncated: false };
  const result = searchFiles(
    saved,
    [],
    "script.morning",
    "reference",
    2,
    "script.wake",
  );
  assert.deepEqual(
    result.hits.map(({ match }) => match.line),
    [4, 5],
  );
  assert.equal(result.truncated, false);
  const open = { ...dashboard, text: "views: []" };
  assert.deepEqual(
    searchFiles(saved, [open], "script.morning", "reference", 2, "script.wake")
      .hits,
    [],
  );
  assert.deepEqual(
    searchFiles(saved, [], "script.morning", "text", 2, "script.wake").hits.map(
      ({ match }) => match.line,
    ),
    [6],
  );
});

test("Dutch deletion warning lists three IDs and the remaining count", async (context) => {
  useDutch(context);
  const files = [1, 2, 3, 4].map((n) => ({
    ...automation,
    key: "key" + n,
    id: "automation.a" + n,
  }));
  const impact = await deletionImpact(
    remote(files),
    { kind: "script", id: "script.wake" },
    "wake",
  );
  assert.match(
    impact.detail,
    /Mogelijke verwijzingen in opgeslagen YAML: automation.a1, automation.a2, automation.a3 en 1 meer\./,
  );
});

test("deletion never says no references when only part of the YAML was searched", async () => {
  const ref = { kind: "script", id: "script.wake" } as const;
  const whole = await deletionImpact(remote([]), ref, "wake");
  assert.match(whole.detail, /^No literal references found/);
  const part = await deletionImpact(remote([], true), ref, "wake");
  assert.match(part.detail, /^Nothing found in the part/);
  assert.doesNotMatch(part.detail, /No literal references/);
});

test("a full list and a home that could not be read are told apart", async () => {
  const all = await savedFiles(remote([script, automation]), "script.wake");
  assert.equal(searchFiles(all, [], "script.wake", "text", 1).limited, true);
  assert.ok(!searchFiles(all, [], "script.wake", "text", 2).limited);
  assert.ok(
    !searchFiles({ ...all, truncated: true }, [], "script.wake", "text")
      .limited,
  );
});
