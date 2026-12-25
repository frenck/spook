import assert from "node:assert/strict";
import test from "node:test";

import { fakeVscode } from "../../../fake-vscode.ts";
import { fakeRemote } from "../../../home.ts";
import { home } from "../../targets/reach/home.ts";

const { window } = fakeVscode();

const { explainTarget, compareTarget } =
  await import("../../../../src/editor/explore/targets/explain.ts");

const hall = {
  includes: [{ type: "area", id: "hall", entities: ["light.one"] }],
  excludes: [],
};

function session(response: unknown = hall) {
  const calls: unknown[] = [];
  const remote = fakeRemote({
    home: "https://home.test/",
    name: "Home",
    request: async (type: string, fields: { target: unknown }) => {
      assert.equal(type, "explain_target");
      calls.push(fields);
      return response;
    },
  });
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
  await explainTarget(
    remote,
    { text: mixed, offset: mixed.indexOf("hall") },
    () => true,
  );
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
  await explainTarget(
    remote,
    { text, offset: text.indexOf("light.turn_on") },
    () => true,
  );
  assert.equal(calls.length, 0);
  assert.equal(picks.length, 1);
  assert.ok(
    picks[0].items.some((item) => item.label === "Unresolved"),
    "Unresolved separator",
  );
  assert.ok(!JSON.stringify(picks[0]).includes("{{"));
});

test("every template says on which line of the file it is", async () => {
  const { remote, picks } = session();
  const text = mixed.replace("]\n", ", '{{ more }}']\n");
  await explainTarget(
    remote,
    { text, offset: text.indexOf("hall") },
    () => true,
    { lineOffset: 10 },
  );
  assert.deepEqual(
    (picks[0].items as { description?: string }[]).flatMap(({ description }) =>
      description?.startsWith("Template") ? [description] : [],
    ),
    ["Template · Line 14", "Template · Line 14", "Template · Line 16"],
  );
});

test("compareTarget refuses a dynamic selection without sending a request", async () => {
  const { remote, calls } = session();
  await assert.rejects(
    compareTarget(
      remote,
      { saved: mixed, text: mixed, offset: mixed.indexOf("hall") },
      () => true,
    ),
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
    { text, offset: text.indexOf("hall") },
    () => true,
    { reveal: (start, end) => selections.push(text.slice(start, end)) },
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
    { text: mixed, offset: mixed.indexOf("hall") },
    () => active,
    { reveal: () => assert.fail("stale selection") },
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
    { text, offset: text.indexOf("living_room") },
    () => true,
    { data: home().data },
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
    { text: unknown, offset: unknown.indexOf("living_room") },
    () => true,
    { data: home().data },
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
    { text, offset: text.indexOf("hall") },
    () => true,
    { data: home().data },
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
    { saved, text, offset: text.indexOf("kitchen") },
    () => true,
    home().data,
  );
  assert.deepEqual(labels(picks[0].items), ["Added", "Ring"]);
});
