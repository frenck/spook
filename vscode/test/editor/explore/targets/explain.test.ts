import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { Remote } from "../../../../src/connection/session.ts";
import { home } from "../../targets/reach/home.ts";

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
    home: "https://home.test/",
    address: "https://home.test/",
    name: "Home",
    client: {
      request: async (type: string, fields: { target: unknown }) => {
        assert.equal(type, "explain_target");
        calls.push(fields);
        return response;
      },
    },
  } as unknown as Remote;
  const picks: {
    items: { label?: string; kind?: number }[];
    title: string;
    placeHolder: string;
  }[] = [];
  window.showQuickPick = async (
    items: { label?: string; kind?: number }[],
    options: { title: string; placeHolder: string },
  ) => {
    picks.push({ items, ...options });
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

const labels = (items: { label?: string }[]) => items.map(({ label }) => label);

test("only what the step can use is included, the rest says it is not for this step", async () => {
  const { remote, picks } = session({
    includes: [
      {
        type: "area",
        id: "living_room",
        entities: ["light.lamp", "light.all", "switch.strip", "light.attic"],
      },
    ],
    excludes: [],
  });
  const text =
    "sequence: [{action: light.turn_off, target: {area_id: living_room}}]";
  await explainTarget(
    remote,
    text,
    text.indexOf("living_room"),
    () => true,
    home().data,
  );
  const [{ items, title, placeHolder }] = picks;
  assert.deepEqual(labels(items), [
    "Included",
    "Lamp",
    "All lights",
    "Not for this step",
    "switch.strip",
    "light.attic",
  ]);
  assert.match(title, /2 included/);
  assert.equal(placeHolder, "Select an entity to inspect it.");

  // This home does not say what that one takes.
  const unknown = text.replace("light.turn_off", "custom.quiet");
  await explainTarget(
    remote,
    unknown,
    unknown.indexOf("living_room"),
    () => true,
    home().data,
  );
  assert.match(picks[1].title, /4 included/);
  assert.match(picks[1].placeHolder, /^Before action-specific filtering/);
});

test("a step that is about settings asks for those as well", async () => {
  const { remote, calls } = session();
  const text = `triggers: [{trigger: battery.became_low, target: {area_id: hall}}]
actions: []`;
  await explainTarget(
    remote,
    text,
    text.indexOf("hall"),
    () => true,
    home().data,
  );
  assert.deepEqual(calls, [
    { target: { area_id: ["hall"] }, primary_entities_only: false },
  ]);
});

test("a change of a target only counts what the step can use", async () => {
  const answers = [
    ["light.lamp"],
    ["light.lamp", "light.lamp_ring", "switch.strip"],
  ];
  const { remote, picks } = session();
  remote.client.request = async <T>() =>
    ({
      includes: [{ type: "area", id: "x", entities: answers.shift() }],
      excludes: [],
    }) as T;
  const saved =
    "sequence: [{action: light.turn_off, target: {area_id: living_room}}]";
  const text = saved.replace("living_room", "[living_room, kitchen]");
  await compareTarget(
    remote,
    saved,
    text,
    text.indexOf("kitchen"),
    () => true,
    home().data,
  );
  assert.deepEqual(labels(picks[0].items), ["Added", "Ring"]);
});
