import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { Remote } from "../../../../src/connection/session.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(
    "export const window = {}; export const QuickPickItemKind = {Separator:-1};",
  );
const { window } = await import(api);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, context);
  },
});
const { explainTarget, compareTarget } =
  await import("../../../../src/editor/explore/targets/explain.ts");
hooks.deregister();

const hall = {
  includes: [{ type: "area", id: "hall", entities: ["light.one"] }],
  excludes: [],
};

function session(response: unknown = hall) {
  const calls: unknown[] = [];
  const remote = {
    name: "Home",
    client: {
      request: async (type: string, fields: { target: unknown }) => {
        assert.equal(type, "explain_target");
        calls.push(fields);
        return response;
      },
    },
  } as unknown as Remote;
  const picks: { items: { label?: string; kind?: number }[]; title: string }[] =
    [];
  window.showQuickPick = async (
    items: { label?: string; kind?: number }[],
    options: { title: string },
  ) => {
    picks.push({ items, title: options.title });
    return undefined;
  };
  return { remote, calls, picks };
}

const mixed = `actions:
  - action: light.turn_on
    target:
      area_id: [hall, '{{ area }}']
      exclude:
        entity_id: '{{ excluded }}'
`;

test("a mixed selection explains only the static area and never leaks template text", async () => {
  const { remote, calls, picks } = session();
  await explainTarget(remote, mixed, mixed.indexOf("hall"), () => true);
  assert.deepEqual(calls, [{ target: { area_id: ["hall"] } }]);
  assert.equal(picks.length, 1);
  assert.match(picks[0].title, /partial/i);
  const labels = picks[0].items.map((item) => item.label ?? "");
  assert.ok(labels.includes("Unresolved"));
  assert.ok(!JSON.stringify(picks[0]).includes("{{"));
});

test("an all-dynamic target sends no request and shows Unresolved", async () => {
  const text = `actions:
  - action: light.turn_on
    target:
      area_id: '{{ area }}'
`;
  const { remote, calls, picks } = session();
  await explainTarget(remote, text, text.indexOf("light.turn_on"), () => true);
  assert.equal(calls.length, 0);
  assert.equal(picks.length, 1);
  assert.ok(
    picks[0].items.some((item) => item.label === "Unresolved"),
    "Unresolved separator",
  );
  assert.ok(!JSON.stringify(picks[0]).includes("{{"));
});

test("compareTarget refuses a dynamic selection without sending a request", async () => {
  const { remote, calls } = session();
  await assert.rejects(
    compareTarget(remote, mixed, mixed, mixed.indexOf("hall"), () => true),
    /cannot be compared/,
  );
  assert.equal(calls.length, 0);
});

test("selecting a dynamic exclusion reveals only the expression in the draft", async () => {
  const { remote } = session();
  const text = "# 🌙\r\n" + mixed.replaceAll("\n", "\r\n");
  window.showQuickPick = async (rows: { label: string }[]) =>
    rows.find((row) => row.label === "Exclude entity");
  const selections: string[] = [];
  await explainTarget(
    remote,
    text,
    text.indexOf("hall"),
    () => true,
    undefined,
    (start, end) => selections.push(text.slice(start, end)),
  );
  assert.deepEqual(selections, ["'{{ excluded }}'"]);
});

test("cancelled or stale template picks do not move the cursor", async () => {
  const { remote } = session();
  let active = true;
  window.showQuickPick = async (rows: { label: string }[]) => {
    active = false;
    return rows.find((row) => row.label === "Include area");
  };
  await explainTarget(
    remote,
    mixed,
    mixed.indexOf("hall"),
    () => active,
    undefined,
    () => assert.fail("stale selection"),
  );
});
