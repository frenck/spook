import assert from "node:assert/strict";
import test from "node:test";
import { editor, type View } from "./tab.ts";
import { rawAnswer, read, turnsOn, walk, type Raw } from "./told.ts";

const text = `alias: Hallway light on motion
triggers: []
actions:
  - action: light.turn_on
    target:
      entity_id: light.hallway
  - delay: 5
`;
const triggers = [
  { index: 0, path: "trigger/0", platform: "state", watches: [] },
  { index: 1, path: "trigger/1", platform: "sun", watches: [] },
];
const lights = (more: Raw = {}, answer: Raw = {}) =>
  rawAnswer(
    {
      steps: [turnsOn("action/0")],
      looked_at: [
        { step: "action/0", entity_id: "light.hallway", value: "off" },
      ],
      ...more,
    },
    answer,
  );
const texts = (view: View) => view.rows.map(({ text }) => read(text));

test("asking opens one tab beside the YAML, with the text of that moment", async (context) => {
  const h = editor(context);
  const doc = h.draft(text);
  await h.type(doc, "delay: 5", "delay: 7");
  await h.ask(doc);
  assert.equal(h.view().heading, "Hallway light on motion");
  assert.equal(h.view().status, "Asking your home…");
  assert.equal(h.view().asking, true);
  assert.deepEqual(h.requests, [
    {
      kind: "automation",
      key: "187",
      config: {
        alias: "Hallway light on motion",
        triggers: [],
        actions: [
          { action: "light.turn_on", target: { entity_id: "light.hallway" } },
          { delay: 7 },
        ],
      },
    },
  ]);

  await h.answer(lights());
  assert.equal(h.view().result, "This would change Hallway light.");
  assert.equal(
    read([h.view().about]),
    "With your home as it is at 9:14 PM. Nothing was switched.",
  );
  assert.deepEqual(texts(h.view()), ["Would turn on Hallway light."]);
  assert.equal(h.view().asking, false);
  assert.equal(h.view().focus, false, "an answer that arrives moves nobody");

  await h.ask(doc);
  assert.equal(h.panels.length, 1);
  assert.equal(h.panels[0].reveals, 1);
  assert.equal(h.requests.length, 2);
});

test("text that changed is said quietly, and nothing is asked by itself", async (context) => {
  const h = editor(context);
  const doc = h.draft(text);
  await h.ask(doc);
  await h.answer(lights());
  const { rows } = h.view();

  await h.type(doc, "delay: 5", "delay: 6");
  assert.equal(h.view().stale, false, "not while somebody types");
  await h.wait(300);
  assert.equal(h.view().stale, true);
  assert.deepEqual(h.view().rows, rows);
  assert.equal(h.requests.length, 1);

  await h.type(doc, "delay: 6", "delay: 5");
  await h.wait(300);
  assert.equal(h.view().stale, false, "it is the text of the answer again");

  await h.type(doc, "delay: 5", "delay: 8");
  await h.wait(300);
  await h.send({ action: "again" });
  await h.answer(lights());
  assert.equal(h.view().stale, false);
  assert.deepEqual((h.requests[1].config as Raw).actions, [
    { action: "light.turn_on", target: { entity_id: "light.hallway" } },
    { delay: 8 },
  ]);
});

test("text that changed while the home was asked is seen after the answer", async (context) => {
  const h = editor(context);
  const doc = h.draft(text);
  await h.ask(doc);
  await h.type(doc, "delay: 5", "delay: 6");
  await h.wait(300);
  await h.answer(lights());
  await h.wait(300);
  assert.equal(h.view().stale, true);
});

test("a value can be changed and put back, and only counts when it is asked", async (context) => {
  const h = editor(context);
  await h.ask(h.draft(text));
  await h.answer(lights());
  const key = "state light.hallway";
  const value = () => h.view().values.find((one) => one.key === key)!;
  assert.equal(value().value, "off");
  assert.equal(value().mark, "");

  await h.send({ action: "change", key, value: "on" });
  assert.equal(value().value, "on");
  assert.equal(value().mark, "Pretended");
  assert.equal(h.view().hint, true);
  assert.equal(h.requests.length, 1);

  await h.send({ action: "again" });
  assert.deepEqual(h.requests[1].assume, { "light.hallway": { state: "on" } });
  await h.answer(
    lights({
      looked_at: [
        {
          step: "action/0",
          entity_id: "light.hallway",
          value: "on",
          pretended: true,
          now: "off",
        },
      ],
    }),
  );
  assert.equal(h.view().hint, false);
  assert.match(h.view().about, /1 pretended value/);
  assert.equal(value().mark, "Pretended");

  await h.send({ action: "back", key });
  assert.equal(value().value, "off");
  assert.equal(value().mark, "");
  assert.equal(h.view().hint, true, "the answer still is about the other one");

  await h.send({ action: "change", key, value: "on" });
  await h.send({ action: "change", key: "clock time", value: "06:30" });
  await h.send({ action: "really" });
  assert.equal(h.view().really, false);
  await h.send({ action: "again" });
  assert.equal(h.requests[2].assume, undefined);
  assert.equal(h.requests[2].at, undefined);
});

test("only a value that is there can be changed, and only to what it can be", async (context) => {
  const h = editor(context);
  await h.ask(h.draft(text));
  await h.answer(lights());
  const key = "state light.hallway";
  await h.send({ action: "change", key, value: "boo" });
  await h.send({ action: "change", key, value: 1 });
  await h.send({ action: "change", key: "state light.other", value: "on" });
  await h.send({ action: "change", key: "clock time", value: "" });
  assert.equal(h.view().really, false);
});

test("a mistake in the YAML is all there is, with its line, and asks nothing", async (context) => {
  const h = editor(context);
  const doc = h.draft("alias: Hall\nactions: [\n");
  await h.ask(doc);
  assert.equal(h.requests.length, 0);
  assert.equal(h.view().rows.length, 1);
  assert.deepEqual(h.view().values, []);
  await h.showLine(h.view().rows[0]);
  assert.equal(h.went.length, 1);
});

test("a mistake Home Assistant sees has its line too, and no values", async (context) => {
  const h = editor(context);
  const doc = h.draft(text);
  await h.ask(doc);
  await h.answer({
    ...lights(),
    run: undefined,
    problem: {
      code: "invalid",
      facts: {
        because: {
          code: "home_assistant",
          facts: { said: "not a valid option" },
        },
      },
      path: ["actions", 1, "delay"],
    },
  });
  assert.equal(h.view().result, "There is a mistake in the YAML.");
  assert.match(texts(h.view())[0], /not a valid option/);
  assert.deepEqual(h.view().values, []);
  await h.showLine(h.view().rows[0]);
  assert.ok(h.went[0].at >= doc.text.indexOf("  - delay"));
});

test("a device that could set something up is asked about first, every time", async (context) => {
  const h = editor(context);
  await h.ask(h.draft(text));
  const asks = {
    ...lights(),
    run: undefined,
    problem: { code: "devices_not_loaded", facts: { names: ["Philips Hue"] } },
    not_loaded: [
      {
        domain: "hue",
        name: "Philips Hue",
        steps: ["trigger/0"],
        saved_steps: [],
      },
    ],
  };
  await h.answer(asks);
  assert.match(h.view().result, /Philips Hue/);
  assert.equal(h.view().devices, true);
  assert.equal(h.requests[0].check_devices, undefined);

  await h.send({ action: "devices" });
  assert.deepEqual(h.requests[1].check_devices, ["hue"]);
  await h.answer(lights());
  assert.equal(h.view().devices, false);

  await h.send({ action: "again" });
  assert.equal(h.requests[2].check_devices, undefined, "it is not remembered");
});

test("checking anyway is about the integrations that were named", async (context) => {
  const asks = (domain: string, name: string) => ({
    ...lights(),
    run: undefined,
    problem: { code: "devices_not_loaded", facts: { names: [name] } },
    not_loaded: [{ domain, name, steps: ["trigger/0"], saved_steps: [] }],
  });
  const h = editor(context);
  const doc = h.draft(text);
  await h.ask(doc);
  await h.send({ action: "devices" });
  assert.equal(h.requests.length, 1, "nothing was asked yet");
  await h.answer(asks("hue", "Philips Hue"));

  // The text names another one by now. The home says so, and asks again.
  await h.type(doc, "delay: 5", "delay: 6");
  await h.wait(300);
  await h.send({ action: "devices" });
  assert.deepEqual(h.requests[1].check_devices, ["hue"]);
  await h.answer(asks("zha", "Zigbee"));
  assert.match(h.view().result, /Zigbee/);
  assert.equal(h.view().devices, true);
  await h.send({ action: "devices" });
  assert.deepEqual(h.requests[2].check_devices, ["zha"]);
});

test("a password is typed unseen, and does not come back as text", async (context) => {
  const field = (settings: Raw, more: Raw = {}) => ({
    field: "code",
    given: false,
    selector: { value: { text: settings } },
    ...more,
  });
  const secret = field({ type: "password" }, { default: { value: "1234" } });
  const h = editor(context);
  await h.ask(h.draft(text));
  await h.answer(lights({}, { fields: [secret] }));
  const value = () => h.view().values.find(({ key }) => key === "field code")!;
  assert.equal(value().input!.as, "password");
  assert.doesNotMatch(JSON.stringify(h.view()), /1234/);

  await h.send({ action: "change", key: "field code", value: "0042" });
  await h.send({ action: "again" });
  assert.deepEqual(h.requests[1].variables, { code: "0042" });
  await h.answer(lights({}, { fields: [secret] }));
  assert.equal(value().value, "0042", "it stays while it is one");

  await h.send({ action: "again" });
  await h.answer(lights({}, { fields: [field({})] }));
  assert.equal(value().input!.as, "text");
  assert.doesNotMatch(JSON.stringify(h.view()), /0042/);
  await h.send({ action: "again" });
  assert.equal(h.requests[3].variables, undefined);
});

test("the only trigger there is gets chosen, and of several somebody chooses", async (context) => {
  const h = editor(context);
  const doc = h.draft(text);
  await h.ask(doc);
  assert.equal(h.requests[0].trigger, undefined);
  await h.answer(
    lights({ asks_for_trigger: true }, { triggers: triggers.slice(0, 1) }),
  );
  assert.deepEqual(h.requests[1].trigger, { index: 0 });
  await h.answer(lights({}, { triggers: triggers.slice(0, 1) }));
  assert.match(h.view().about, /Started by: 1\. /);

  const several = editor(context);
  await several.ask(several.draft(text));
  await several.answer(lights({ asks_for_trigger: true }, { triggers }));
  assert.equal(several.requests.length, 1);
  assert.equal(several.view().values[0].label, "Trigger that starts it");
  await several.send({ action: "change", key: "trigger", value: "1" });
  await several.send({ action: "again" });
  assert.deepEqual(several.requests[1].trigger, { index: 1 });
});

test("a trigger that is no longer there is not asked for again", async (context) => {
  const h = editor(context);
  await h.ask(h.draft(text));
  await h.answer(lights({ asks_for_trigger: true }, { triggers }));
  await h.send({ action: "change", key: "trigger", value: "1" });
  await h.send({ action: "again" });
  await h.answer({
    ...lights(),
    run: undefined,
    problem: { code: "no_trigger_at", facts: { count: 1, index: 1 } },
  });
  assert.equal(h.requests[2].trigger, undefined);
  await h.answer(lights());
  assert.equal(h.view().result, "This would change Hallway light.");
});

test("what changes compared to saved is only there when it differs", async (context) => {
  const h = editor(context);
  await h.ask(h.draft(text, { revision: "1", original: text } as object));
  const saved = { there: true, same: false, loaded: true, revision: "1" };
  await h.answer(lights({}, { saved: { ...saved, same: true } }));
  assert.equal(h.view().other, "");
  await h.send({ action: "again" });
  await h.answer(
    lights({}, { saved: { problem: { code: "not_saved", facts: {} } } }),
  );
  assert.equal(h.view().other, "");
  await h.send({ action: "again" });
  await h.answer(lights({}, { saved }));
  assert.equal(h.view().other, "What Changes Compared to Saved?");

  await h.send({ action: "change", key: "state light.hallway", value: "on" });
  await h.send({ action: "other" });
  assert.equal(h.requests[3].compare, true);
  assert.deepEqual(h.requests[3].assume, { "light.hallway": { state: "on" } });
  await h.answer(
    lights(
      {},
      {
        saved,
        saved_run: walk(),
        compared: {
          same: false,
          differences: [{ what: "only", in: "draft", draft: "action/0" }],
        },
      },
    ),
  );
  assert.equal(h.view().result, "With these values, they do not do the same.");
  assert.deepEqual(texts(h.view()), ["Saved: Does not do this."]);
  assert.equal(h.view().other, "What Would This Do Now?");

  await h.send({ action: "again" });
  assert.equal(h.requests[4].compare, true, "it stays the same question");
  await h.answer(lights({}, { saved }));
  await h.send({ action: "other" });
  assert.equal(h.requests[5].compare, undefined);
});

test("a line opens beside the answer, unless it is no longer there", async (context) => {
  const h = editor(context);
  const doc = h.draft(text);
  await h.ask(doc);
  await h.answer(lights());
  const [row] = h.view().rows;
  await h.showLine(row);
  assert.deepEqual(h.went, [
    { uri: String(doc.uri), at: doc.text.indexOf("- action") },
  ]);

  await h.type(doc, "light.turn_on", "light.turn_off");
  await h.showLine(row);
  assert.equal(h.went.length, 1);
  assert.deepEqual(h.said, ["That place changed or moved since this answer."]);

  // A place of an answer from before is not one of this answer.
  await h.send({ target: 0, version: h.view().version - 1 });
  assert.equal(h.said.length, 1);
});

test("a lost connection keeps the answer, and asks nothing when it is back", async (context) => {
  const h = editor(context);
  await h.ask(h.draft(text));
  await h.answer(lights());
  await h.send({ action: "again" });
  await h.connect(undefined, h.remote().home);
  assert.equal(h.view().offline, true);
  assert.equal(h.view().asking, false);
  assert.match(h.view().status, /^Disconnected · Asked at /);
  assert.equal(h.view().result, "This would change Hallway light.");
  await h.send({ action: "again" });
  assert.equal(h.requests.length, 2);

  await h.connect(h.makeRemote());
  assert.equal(h.view().offline, false);
  assert.equal(h.requests.length, 2);
  await h.answer(lights({ steps: [] }));
  assert.equal(
    texts(h.view()).length,
    1,
    "an answer to a question that was cut off is not shown",
  );
  await h.send({ action: "again" });
  assert.equal(h.requests.length, 3);
});

test("a question cut off before its first answer says so", async (context) => {
  const h = editor(context);
  await h.ask(h.draft(text));
  await h.connect(undefined, h.remote().home);
  assert.deepEqual(texts(h.view()), [
    "The connection was lost before there was an answer.",
  ]);
});

test("another home, or signing out, takes the answer away", async (context) => {
  for (const next of ["https://other.test/", undefined]) {
    const h = editor(context);
    await h.ask(h.draft(text));
    await h.answer(lights());
    await h.connect(next ? h.makeRemote(next) : undefined);
    assert.equal(h.panels[0].disposed, true);
  }
});

test("a home that does not answer is not a home where nothing happens", async (context) => {
  const h = editor(context);
  await h.ask(h.draft(text));
  await h.answer(new Error("Boo"));
  assert.match(texts(h.view())[0], /could not read the answer.*says nothing/);
  assert.equal(h.view().result, "");

  await h.send({ action: "again" });
  await h.answer(lights());
  await h.send({ action: "again" });
  await h.answer(new Error("Boo"));
  assert.equal(h.view().result, "This would change Hallway light.");
  assert.match(h.said[0], /still the answer from before/);
});

test("another automation starts over, with nothing pretended", async (context) => {
  const h = editor(context);
  await h.ask(h.draft(text));
  await h.answer(lights());
  await h.send({ action: "change", key: "state light.hallway", value: "on" });

  const file = h.file("- alias: Stairs\n  actions: []\n");
  await h.ask(file, "Stairs");
  assert.equal(h.panels.length, 1);
  assert.equal(h.view().heading, "Stairs");
  assert.equal(h.view().result, "");
  assert.equal(h.view().really, false);
  assert.equal(h.requests[1].assume, undefined);
});

const cannotTell = (code: string) => ({
  ...lights(),
  run: undefined,
  problem: { code, facts: {} },
});

test("Spook looks while it asks, and only a run nobody can tell puzzles it", async (context) => {
  const h = editor(context);
  await h.ask(h.draft(text));
  assert.equal(h.view().mood, "looking");
  await h.answer(cannotTell("not_told"));
  assert.equal(h.view().mood, "puzzled");
  await h.send({ action: "again" });
  await h.answer(lights());
  assert.equal(h.view().mood, undefined);

  // A mistake is somebody's own, and a lost connection is no fun either.
  await h.send({ action: "again" });
  await h.answer(cannotTell("invalid_no_reason"));
  assert.equal(h.view().mood, undefined);
  const lost = editor(context);
  await lost.ask(lost.draft(text));
  await lost.connect(undefined, lost.remote().home);
  assert.equal(lost.view().mood, undefined);
});

test("the main button is the one next to what changed", async (context) => {
  const h = editor(context);
  const doc = h.draft(text);
  await h.ask(doc);
  assert.equal(h.view().main, "");
  await h.answer(lights());
  assert.equal(h.view().main, "", "an answer has no next step of its own");

  await h.type(doc, "delay: 5", "delay: 6");
  await h.wait(300);
  assert.equal(h.view().main, "again");
  await h.send({
    action: "change",
    key: "state light.hallway",
    value: "on",
  });
  assert.equal(h.view().hint, true);
  assert.equal(h.view().main, "again-with");

  const asks = editor(context);
  await asks.ask(asks.draft(text));
  await asks.answer({
    ...cannotTell("devices_not_loaded"),
    not_loaded: [
      { domain: "hue", name: "Philips Hue", steps: [], saved_steps: [] },
    ],
  });
  assert.equal(asks.view().main, "devices");

  const failed = editor(context);
  await failed.ask(failed.draft(text));
  await failed.answer(new Error("Boo"));
  assert.deepEqual(
    [failed.view().mood, failed.view().main],
    [undefined, "again"],
  );
});
