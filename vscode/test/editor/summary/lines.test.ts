import assert from "node:assert/strict";
import test from "node:test";

import { changesText } from "../../../src/editor/drafts/history/changes.ts";
import { entityCatalog } from "../../../src/editor/home/entities.ts";
import {
  type KnownHome,
  needsHome,
  summaryOf,
} from "../../../src/editor/summary/lines.ts";
import {
  changesOf,
  readVersion,
  type Shape,
  type Version,
} from "../../../src/editor/summary/version.ts";
import { targetRegistry } from "../../../src/editor/targets/target-registry.ts";

type Row = Record<string, unknown> & { id: string };

function inventory(
  entities: Row[] = [],
  states: { id: string; attributes?: object }[] = [],
  entity_renames = {},
) {
  const registry = targetRegistry({
    entities: [
      { id: "light.hall", name: "Hall light", area_id: "hallway" },
      { id: "light.kitchen", name: "Kitchen light", area_id: "kitchen" },
      { id: "lock.front", name: "Front door", area_id: "hallway" },
      ...entities,
    ],
    devices: [{ id: "hub", name: "Door hub" }],
    areas: [
      { id: "hallway", name: "Hallway" },
      { id: "kitchen", name: "Kitchen" },
    ],
    floors: [],
    labels: [{ id: "outside", name: "Outside" }],
    entity_renames,
  });
  const list = entityCatalog(
    [
      { id: "light.hall" },
      { id: "light.kitchen" },
      { id: "lock.front" },
      ...states,
    ].map(({ id, ...rest }) => ({ entity_id: id, state: "on", ...rest })),
  );
  assert.equal(registry.complete, true);
  return { registry, states: new Map(list.map((one) => [one.id, one])) };
}

const automation: Shape = { kind: "automation" };
const steps = (...actions: string[]) =>
  "triggers: []\nactions:\n" + actions.map((one) => `  - ${one}\n`).join("");
const on = (target: string, action = "light.turn_on") =>
  `{action: ${action}, target: {${target}}}`;

function lines(
  before: string,
  after: string,
  known: KnownHome | undefined = { inventory: inventory() },
  shape = automation,
) {
  const [was, is] = [readVersion(before, shape), readVersion(after, shape)];
  assert.ok(was && is);
  return summaryOf(was, is, known).lines;
}

test("a small change without new devices is one line", () => {
  const light = on("entity_id: light.hall");
  assert.deepEqual(lines(steps(light), steps(light, "{delay: 5}")), [
    "Added: 1 action",
  ]);
  assert.deepEqual(lines("mode: single # why\n", "mode: single\n"), [
    "Only comments or formatting changed",
  ]);
  assert.deepEqual(lines("mode: single\nmax: 2\n", "max: 2\nmode: single\n"), [
    "Only comments or formatting changed",
  ]);
});

test("a device that moves to another action is not new", () => {
  const [hall, kitchen] = ["light.hall", "light.kitchen"].map((id) =>
    on("entity_id: " + id),
  );
  assert.deepEqual(lines(steps(hall, kitchen), steps(kitchen, hall)), [
    "Moved: 1 action",
  ]);
  const off = on("entity_id: light.hall", "light.turn_off");
  assert.deepEqual(lines(steps(hall, kitchen), steps(kitchen, off)).length, 1);
});

test("an entity that was renamed is not new, whichever ID is written", () => {
  const home = {
    inventory: inventory([], [], { "light.old": "light.hall" }),
  };
  const [old, now] = ["light.old", "light.hall"].map((id) =>
    steps(on("entity_id: " + id)),
  );
  assert.deepEqual(lines(old, now, home), ["Changed: 1 action"]);
  assert.deepEqual(lines(now, old, home), ["Changed: 1 action"]);
});

test("a lock behind an area comes first, and says where it is", () => {
  const [, added] = lines(
    steps(),
    steps(
      on("entity_id: light.kitchen"),
      on("area_id: hallway", "lock.unlock"),
    ),
  );
  assert.equal(
    added,
    "New: Front door (lock, through Hallway), Kitchen light, Hallway (area)",
  );
  // The lights of the hallway are not the lock of the hallway.
  assert.equal(
    lines(steps(), steps(on("area_id: hallway")))[1],
    "New: Hallway (area)",
  );
  // The same area, and something else that happens to it.
  assert.equal(
    lines(
      steps(on("area_id: hallway")),
      steps(on("area_id: hallway", "homeassistant.turn_off")),
    )[1],
    "New: Front door (lock, through Hallway)",
  );
});

test("what an area keeps for itself is not reached through it", () => {
  const home = (flag: object) => ({
    inventory: inventory([
      { id: "lock.shed", name: "Shed", area_id: "kitchen", ...flag },
    ]),
  });
  const change = [
    steps(),
    steps(on("area_id: kitchen", "lock.unlock")),
  ] as const;
  assert.match(lines(...change, home({}))[1], /Shed \(lock/);
  for (const flag of [{ hidden: true }, { disabled: true }])
    assert.equal(lines(...change, home(flag))[1], "New: Kitchen (area)");
});

test("groups, scenes, labels and devices are looked behind", () => {
  const cover = { device_class: "garage", friendly_name: "Garage" };
  const home = {
    inventory: inventory(
      [
        { id: "valve.water", name: "Water", labels: ["outside"] },
        { id: "alarm_control_panel.home", name: "Alarm", device_id: "hub" },
      ],
      [
        { id: "cover.garage", attributes: cover },
        {
          id: "group.all",
          attributes: { entity_id: ["cover.garage", "light.hall"] },
        },
        {
          id: "scene.night",
          attributes: { entity_id: ["group.all"], friendly_name: "Night" },
        },
      ],
    ),
  };
  const told = (step: string) => lines(steps(), steps(step), home)[1];
  assert.equal(
    told(on("entity_id: group.all", "cover.open_cover")),
    "New: Garage (garage door, through group.all), group.all",
  );
  assert.equal(told(on("entity_id: group.all")), "New: group.all");
  assert.equal(
    told("{scene: scene.night}"),
    "New: Garage (garage door, through Night), Night",
  );
  assert.equal(
    told(on("label_id: outside", "valve.open_valve")),
    "New: Water (valve, through Outside), Outside (label)",
  );
  assert.equal(
    told(on("device_id: hub", "alarm_control_panel.alarm_disarm")),
    "New: Alarm (alarm, through Door hub), Door hub (device)",
  );
});

test("what a target leaves out is new once it no longer does", () => {
  const home = {
    inventory: inventory(
      [{ id: "group.doors", name: "Doors" }],
      [
        {
          id: "group.doors",
          attributes: { entity_id: ["lock.front", "lock.back"] },
        },
        { id: "lock.back" },
      ],
    ),
  };
  const unlock = (target: string) => on(target, "lock.unlock");
  const less = unlock("area_id: hallway, exclude: {entity_id: lock.front}");
  const all = unlock("area_id: hallway");
  const door = "New: Front door (lock, through Hallway)";
  assert.deepEqual(lines(steps(less), steps(all), home), [
    "Changed: 1 action",
    door,
  ]);
  assert.deepEqual(lines(steps(all), steps(less), home), ["Changed: 1 action"]);
  assert.deepEqual(lines(steps(), steps(less), home), [
    "Added: 1 action",
    "New: Hallway (area)",
  ]);
  // It is about that one action, and another one can still get there.
  assert.equal(
    lines(steps(), steps(less, all), home)[1],
    door + ", Hallway (area)",
  );
  assert.deepEqual(lines(steps(less, all), steps(all), home), [
    "Removed: 1 action",
  ]);

  // Home Assistant takes it out of the members of a group too.
  const doors = unlock("entity_id: group.doors");
  const oneDoor = unlock(
    "entity_id: group.doors, exclude: {entity_id: lock.front}",
  );
  assert.equal(
    lines(steps(), steps(oneDoor), home)[1],
    "New: lock.back (lock, through Doors), Doors",
  );
  assert.equal(
    lines(steps(oneDoor), steps(doors), home)[1],
    "New: Front door (lock, through Doors)",
  );
  // A group that is left out takes its members along.
  assert.deepEqual(
    lines(
      steps(),
      steps(unlock("area_id: hallway, exclude: {entity_id: group.doors}")),
      home,
    ).slice(1),
    ["New: Hallway (area)"],
  );

  // Without the home, only the home can tell.
  const [was, is] = [less, all].map((step) =>
    readVersion(steps(step), automation),
  );
  assert.equal(needsHome(was!, is!), true);
  assert.equal(needsHome(was!, was!), false);
});

test("a group that two actions get to is looked behind for both", () => {
  const home = {
    inventory: inventory(
      [],
      [
        {
          id: "group.all",
          attributes: { entity_id: ["lock.front", "light.hall", "group.more"] },
        },
        // These two contain each other.
        { id: "group.more", attributes: { entity_id: ["group.all"] } },
        { id: "scene.night", attributes: { entity_id: ["group.all"] } },
      ],
    ),
  };
  const [light, scene] = [on("entity_id: group.all"), "{scene: scene.night}"];
  const expected =
    "New: Front door (lock, through scene.night), group.all, scene.night";
  for (const actions of [
    [light, scene],
    [scene, light],
    [light, light, scene, scene],
  ])
    assert.equal(lines(steps(), steps(...actions), home)[1], expected);
});

test("a hundred new entities are a few names, and every door", () => {
  const ids = Array.from({ length: 100 }, (_, index) => index);
  const home = {
    inventory: inventory(
      [],
      ids.flatMap((index) => [
        { id: `light.l${index}` },
        ...(index < 6 ? [{ id: `lock.l${index}` }] : []),
      ]),
    ),
  };
  const all = [
    ...ids.map((index) => `light.l${index}`),
    ...ids.slice(0, 6).map((index) => `lock.l${index}`),
  ];
  const [, added, ...rest] = lines(
    steps(),
    steps(on(`entity_id: [${all.join(", ")}]`, "homeassistant.turn_on")),
    home,
  );
  assert.deepEqual(rest, []);
  assert.equal(added.match(/\(lock\)/g)?.length, 6);
  assert.match(added, /^New: lock\.l0 \(lock\)/);
  assert.match(added, /light\.l0, light\.l1, light\.l2, 97 more$/);
});

test("a name stays whole and on its line, in any script", () => {
  const home = (name: string) => ({
    inventory: inventory(
      [],
      [{ id: "lock.genkan", attributes: { friendly_name: name } }],
    ),
  });
  const change = [
    steps(),
    steps(on("entity_id: lock.genkan", "lock.unlock")),
  ] as const;
  assert.equal(
    lines(...change, home("玄関のスマートロック"))[1],
    "New: 玄関のスマートロック (lock)",
  );
  const [, tricked] = lines(
    ...change,
    home("Lamp\nNot checked: nothing \u202egnihton"),
  );
  assert.doesNotMatch(tricked, /[\n\u202e]/);
  assert.match(lines(...change, home("鍵".repeat(500)))[1], /鍵… \(lock\)$/);
});

test("what cannot be known is said, and only when it is new", () => {
  const open = on(`entity_id: "{{ trigger.entity_id }}"`, "lock.unlock");
  const [, unchecked, ...rest] = lines(
    steps(),
    steps(
      open,
      "{action: script.goodnight}",
      on("entity_id: [light.nowhere, lock.gone]"),
    ),
    {
      inventory: inventory(
        [],
        [
          {
            id: "script.goodnight",
            attributes: { friendly_name: "Good night" },
          },
        ],
      ),
    },
  ).slice(1);
  assert.deepEqual(rest, []);
  assert.equal(
    unchecked,
    "Not checked: 1 template that can reach anything · what Good night does · lock.gone and light.nowhere, not found in this home",
  );
  assert.deepEqual(lines(steps(open), steps(open, "{delay: 5}")), [
    "Added: 1 action",
  ]);
  // A template in a message only writes something.
  const message = `{action: notify.send_message, data: {message: "{{ now() }}"}}`;
  assert.deepEqual(lines(steps(), steps(message)), ["Added: 1 action"]);
});

test("without a home there are IDs, and the reason", () => {
  const change = [
    steps(),
    steps(on("entity_id: [light.hall, lock.front]")),
  ] as const;
  assert.deepEqual(lines(...change, { why: "disconnected" }).slice(1), [
    "New: lock.front (lock), light.hall",
    "Not checked: what is in your home, because there is no connection",
  ]);
  assert.match(
    lines(...change, { why: "unreadable" })[2],
    /because Spook could not read it$/,
  );
  assert.match(
    lines(...change, { inventory: inventory(), since: Date.now() })[2],
    /^Not checked: what changed in your home since \d/,
  );
});

test("the home is only asked about something new", () => {
  const needed = (before: string, after: string) =>
    needsHome(
      readVersion(before, automation)!,
      readVersion(after, automation)!,
    );
  const hall = on("entity_id: light.hall");
  assert.equal(needed(steps(hall), steps(hall, "{delay: 5}")), false);
  assert.equal(needed(steps(hall), steps()), false);
  assert.equal(needed(steps(), steps(hall)), true);
  assert.equal(
    needed(
      steps(on("area_id: hallway")),
      steps(on("area_id: hallway", "lock.unlock")),
    ),
    true,
  );
});

test("what a blueprint is given counts when the home knows it", () => {
  const instance = (input: string) =>
    `use_blueprint: {path: a/b.yaml, input: {${input}}}\n`;
  const after = instance(
    "door: lock.front, target: {area_id: kitchen}, words: hallway.light",
  );
  assert.deepEqual(lines("triggers: []\nactions: []\n", after).slice(1), [
    "New: Front door (lock), Kitchen (area)",
    "Not checked: what the blueprint does",
  ]);
  assert.deepEqual(lines(instance(""), instance("door: lock.front")).slice(1), [
    "New: Front door (lock)",
  ]);
});

test("scenes and dashboards tell what they use too", () => {
  assert.deepEqual(
    lines("entities: {}\n", "entities: {lock.front: locked}\n", undefined, {
      kind: "scene",
    }),
    ["Added: 1 entity", "New: Front door (lock)"],
  );
  assert.deepEqual(
    lines(
      "views: []\n",
      "views: [{cards: [{type: tile, entity: lock.front}, {type: 'custom:x', entity: light.hall}]}]\n",
      undefined,
      { kind: "dashboard" },
    ),
    ["Added: 1 view", "New: Front door (lock)", "Not checked: 1 custom card"],
  );
});

test("a template that reads an entity uses it", () => {
  const sensor = `{variables: {locked: "{{ is_state('lock.front', 'locked') }}"}}`;
  assert.equal(lines(steps(), steps(sensor))[1], "New: Front door (lock)");
});

test("YAML with a mistake is not compared", () => {
  assert.equal(readVersion("actions: [", automation), undefined);
  assert.equal(readVersion("- a\n", automation), undefined);
  assert.equal(readVersion("mode: !input mode\n", automation), undefined);
  assert.ok(
    readVersion("mode: !input mode\n", {
      context: undefined,
      dashboard: false,
    }),
  );
});

function changed(before: string, after: string, context?: string) {
  const shape = { context, dashboard: false };
  return changesText(
    changesOf(readVersion(before, shape)!, readVersion(after, shape)!),
  );
}

test("one changed automation in a file says what changed inside it", () => {
  const row = (id: string, actions: string) =>
    `- id: ${id}\n  alias: ${id}\n  triggers: []\n  actions: [${actions}]\n`;
  const [a, b] = [row("a", ""), row("b", "")];
  const longer = row("b", "{delay: 5}");
  assert.equal(changed(a + b, a + longer, "automation"), "Added: 1 action");
  assert.equal(
    changed(a + b, row("a", "{delay: 1}") + longer, "automation"),
    "Changed: 2 automations",
  );
  assert.equal(changed(a + b, b + a, "automation"), "Moved: 1 automation");
  assert.equal(
    changed(a + b + b, a + b + longer, "automation"),
    "Changed: 1 automation",
  );
  assert.equal(
    changed(a + b, longer + row("c", ""), "automation"),
    "Changed: 1 automation · Added: 1 automation · Removed: 1 automation",
  );
});

test("a long file finds the same automation without comparing them all", () => {
  // How often an ID is looked at.
  const looks = (automations: number) => {
    let looked = 0;
    const version = (from: number): Version => ({
      items: [],
      shape: { context: "automation", dashboard: false },
      content: Array.from({ length: automations }, (_, index) => ({
        get id() {
          looked++;
          return "test_" + (from + index);
        },
        alias: index < 2 ? "Test" : "Test " + (from + index),
      })),
    });
    // The first ones are gone, and as many new ones came at the end.
    const gone = automations / 10;
    assert.deepEqual(changesOf(version(0), version(gone)), [
      { key: "automation", count: 2, added: gone, removed: gone },
    ]);
    return looked;
  };
  assert.ok(looks(1000) < 12 * looks(100));
});

test("scripts, packages and other files have their own words", () => {
  const script = "a: {sequence: []}\nb: {sequence: []}\n";
  assert.equal(
    changed(script, script + "c: {sequence: []}\n", "script"),
    "Added: 1 script",
  );
  assert.equal(
    changed(script, script.replace("[]", "[{delay: 1}]"), "script"),
    "Added: 1 action",
  );
  const pack = "automation:\n  - id: a\n    actions: []\nscript: {}\n";
  assert.equal(
    changed(pack, pack.replace("actions: []", "actions: [{delay: 1}]")),
    "Added: 1 action",
  );
  assert.equal(
    changed(pack, pack.replace("id: a", "id: b") + "group: {}\n"),
    "Changed: group · Added: 1 automation · Removed: 1 automation",
  );
  assert.equal(changed("- a\n- b\n", "- a\n- b\n- c\n"), "Added: 1 item");
  assert.equal(
    changed("mode: !input one\n", "mode: !input two\n"),
    "Changed: mode",
  );
});

test("a file tells about the entities of every automation in it", () => {
  const file = (id: string) =>
    `- alias: One\n  triggers: []\n  actions: []\n- alias: Two\n  triggers: []\n  actions:\n    - action: lock.unlock\n      target:\n        entity_id: ${id}\n`;
  assert.deepEqual(
    lines(file("lock.none"), file("lock.front"), undefined, {
      context: "automation",
      dashboard: false,
    }),
    ["Changed: 1 action", "New: Front door (lock)"],
  );
});
