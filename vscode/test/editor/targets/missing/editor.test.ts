import assert from "node:assert/strict";
import test from "node:test";

import { useDutch } from "../../../dutch.ts";
import { entities, ids, missingHost, window } from "./host.ts";

const forum = `alias: From a forum # light.old
triggers:
  - trigger: state
    entity_id: binary_sensor.old_door
  - trigger: state
    entity_id: [light.old, 'light.old_two']
conditions:
  - "{{ is_state('light.old', 'off') }}"
actions:
  - action: light.turn_on
    target: {entity_id: "light.old", area_id: old_room}
`;
const home = {
  entities: entities("light.lamp", "light.desk", "binary_sensor.door"),
  areas: [{ id: "office", name: "Office" }],
};

test("one question per missing thing, one difference and one edit", async () => {
  const host = missingHost(forum, home);
  await host.run("office", "binary_sensor.door", "light.lamp", "light.desk");

  assert.deepEqual(
    host.pickers.map(({ title }) => title),
    [
      "Area not in this home: old_room · 1 of 4",
      "Entity not in this home: binary_sensor.old_door · 2 of 4",
      "Entity not in this home: light.old · 3 of 4",
      "Entity not in this home: light.old_two · 4 of 4",
    ],
  );
  assert.equal(
    host.pickers[2].placeholder,
    "Used in 1 trigger, in 1 action, and in 1 template. Choose what to use instead.",
  );
  const expected = forum
    .replace("[light.old, 'light.old_two']", "[light.lamp, 'light.desk']")
    .replace("is_state('light.old'", "is_state('light.lamp'")
    .replace('"light.old", area_id: old_room', '"light.lamp", area_id: office')
    .replace("binary_sensor.old_door", "binary_sensor.door");
  assert.equal(host.reviews.length, 1);
  assert.equal(host.reviews[0].next, expected);
  assert.match(host.reviews[0].question, /To replace: 4\. To leave as is: 0\./);
  assert.match(host.reviews[0].question, /1 other mention stays/);
  assert.equal(host.edits.length, 1, "one undo puts everything back");
  assert.equal(host.text, expected, "the comment stays");
});

test("nothing is chosen in advance, and Enter without looking skips", async () => {
  const host = missingHost(forum, home);
  const enter = (picker: { activeItems: { label: string }[] }) =>
    picker.activeItems[0].label;
  await host.run(enter, enter, enter, enter);
  assert.equal(host.pickers.length, 4);
  assert.deepEqual(host.reviews, []);
  assert.deepEqual(host.edits, []);
});

test("skipped things stay, and going back shows what was chosen", async () => {
  const host = missingHost(forum, home);
  await host.run(
    "Skip",
    "binary_sensor.door",
    "Back",
    (picker) => {
      assert.equal(picker.items[0].label, "Skip");
      assert.equal(picker.activeItems[0].label, "binary_sensor.door");
      assert.match(picker.activeItems[0].detail!, /You chose this before/);
      return "Back";
    },
    (picker) => {
      assert.equal(picker.activeItems[0].label, "Skip");
      assert.equal(picker.activeItems[0].detail, "You chose this before");
      assert.deepEqual(picker.buttons, [], "nothing comes before the first");
      return "Skip";
    },
    "light.lamp",
    "Skip",
  );
  // What had an answer already is not asked again.
  assert.deepEqual(
    host.pickers.map(({ title }) => title.slice(-6)),
    ["1 of 4", "2 of 4", "3 of 4", "2 of 4", "1 of 4", "3 of 4", "4 of 4"],
  );
  assert.match(host.text, /area_id: old_room/);
  assert.match(host.text, /\[light\.lamp, 'light\.old_two'\]/);
});

test("Escape changes nothing and offers to go on with the same choices", async () => {
  const host = missingHost(forum, home);
  await host.run("office", "binary_sensor.door", "Escape");
  assert.equal(host.text, forum);
  assert.deepEqual(host.said, [
    "Nothing is replaced yet. You chose 2 replacements.",
  ]);

  await host.again("light.lamp", "Skip");
  assert.equal(host.pickers[3].title, host.pickers[2].title);
  assert.match(host.text, /area_id: office/);
  assert.match(host.text, /binary_sensor\.door/);
});

test("Escape before any choice needs no word", async () => {
  const host = missingHost(forum, home);
  await host.run("Skip", "Escape");
  assert.deepEqual([...host.said, ...host.warned], []);
});

test("a refused difference keeps the choices", async () => {
  const host = missingHost(forum, home);
  host.approve = false;
  await host.run("office", "Skip", "Skip", "Skip");
  assert.equal(host.text, forum);
  assert.match(host.said[0], /You chose 1 replacement\.$/);

  host.approve = true;
  await host.again("light.desk");
  assert.match(host.text, /area_id: office/);
  assert.match(host.text, /'light\.desk'/);
});

test("the rest can be skipped as soon as there is something to replace", async () => {
  const host = missingHost(forum, home);
  const rest = "Skip the Rest and Show the Difference";
  await host.run("office", rest);
  assert.ok(!host.pickers[0].items.some(({ label }) => label === rest));
  assert.match(host.reviews[0].question, /To replace: 1\. To leave as is: 3\./);
  assert.match(host.text, /area_id: office/);
});

test("text that changes halfway keeps the choices for what is still missing", async () => {
  const host = missingHost(forum, home);
  await host.run("office", () => {
    host.text = "# Written meanwhile\n" + forum;
    host.doc.version++;
    return "binary_sensor.door";
  });
  assert.deepEqual(host.edits, []);
  assert.match(host.said[0], /^The YAML changed while you were choosing\./);

  await host.again("binary_sensor.door", "light.lamp", "light.desk");
  assert.ok(host.text.startsWith("# Written meanwhile\nalias:"));
  assert.match(host.text, /area_id: office/);
  assert.match(host.text, /\[light\.lamp, 'light\.desk'\]/);
});

test("a lost connection halfway changes nothing and can go on afterwards", async () => {
  const host = missingHost(forum, home);
  await host.run("office", () => {
    host.connected = false;
    return "binary_sensor.door";
  });
  assert.deepEqual(host.edits, []);
  assert.match(host.said[0], /^The connection to your home changed/);

  await host.again();
  assert.match(host.said[1], /^Could not verify the current targets\./);
  assert.equal(host.pickers.length, 2, "no questions about an old home");

  host.connected = true;
  await host.again("binary_sensor.door", "light.lamp", "light.desk");
  assert.equal(host.edits.length, 1);
});

test("a goodbye closes the question and forgets the choices", async () => {
  const host = missingHost(forum, home);
  await host.run("office", () => {
    host.clear();
    return new Promise(() => {});
  });
  assert.deepEqual([...host.said, ...host.warned], []);

  await host.run("office", "Escape");
  assert.equal(host.said.length, 1);
  host.clear();
  await host.again("light.lamp");
  assert.equal(host.pickers.length, 4, "an old message starts nothing");
});

test("a replacement that went away is asked again", async () => {
  const host = missingHost(forum, home);
  await host.run(
    "office",
    "Skip",
    "light.lamp",
    () => {
      host.home.entities = entities("light.desk", "binary_sensor.door");
      return "Skip";
    },
    (picker) => {
      assert.match(picker.title, /light\.old · 3 of 4/);
      assert.match(
        picker.placeholder,
        /^light\.lamp is no longer in this home\. Choose again\./,
      );
      assert.ok(!ids(picker).includes("light.lamp"));
      return "light.desk";
    },
  );
  assert.equal(host.reviews.length, 1);
  assert.match(host.text, /\[light\.desk, 'light\.old_two'\]/);
});

test("something that is in the home by now stays as it is", async () => {
  const host = missingHost(forum, home);
  await host.run("office", "Skip", "light.lamp", () => {
    host.home.entities.push({ id: "light.old" });
    return "Skip";
  });
  assert.match(host.reviews[0].question, /In your home by now: light\.old\./);
  assert.match(host.text, /\[light\.old, 'light\.old_two'\]/);
  assert.match(host.text, /area_id: office/);

  const only = missingHost(forum, home);
  await only.run("Skip", "Skip", "light.lamp", () => {
    only.home.entities.push({ id: "light.old" });
    return "Skip";
  });
  assert.deepEqual(only.reviews, []);
  assert.match(only.said[0], /no longer missing\. Nothing is replaced\.$/);
});

test("a home that changes while the difference is open gets another look", async () => {
  // The replacement went away, so nothing is written until somebody chose again.
  const host = missingHost(forum, home);
  host.approve = () => {
    host.approve = true;
    host.home.entities = entities("light.desk", "binary_sensor.door");
    return true;
  };
  await host.run("office", "Skip", "light.lamp", "Skip", (picker) => {
    assert.equal(host.edits.length, 0);
    assert.match(
      picker.placeholder,
      /^light\.lamp is no longer in this home\. Choose again\./,
    );
    return "light.desk";
  });
  assert.equal(host.reviews.length, 2);
  assert.equal(host.edits.length, 1);
  assert.match(host.text, /\[light\.desk, 'light\.old_two'\]/);
  assert.match(host.text, /area_id: office/);

  // What was missing came back. That is a smaller change, so it is shown first.
  const back = missingHost(forum, home);
  back.approve = () => {
    back.approve = true;
    back.home.entities.push({ id: "light.old" });
    return true;
  };
  await back.run("office", "Skip", "light.lamp", "Skip");
  assert.equal(back.pickers.length, 4, "nothing is asked twice");
  assert.equal(back.reviews.length, 2);
  assert.match(back.reviews[1].question, /In your home by now: light\.old\./);
  assert.equal(back.edits.length, 1);
  assert.match(back.text, /\[light\.old, 'light\.old_two'\]/);
});

test("somebody can look at another file while a question is open", async () => {
  const host = missingHost(forum, home);
  await host.run("office", "Skip", "Skip", (picker) => {
    assert.ok(picker.ignoreFocusOut);
    window.activeTextEditor = { document: { uri: "other" } };
    return "Skip";
  });
  assert.equal(host.shown, 1);
  assert.equal(host.edits.length, 1);
});

test("a renamed entity comes first, says so and stays a question", async () => {
  const host = missingHost(forum, {
    ...home,
    entities: entities("light.old_three", "light.zzz", "binary_sensor.door"),
    entity_renames: { "light.old": "light.zzz" },
  });
  await host.run("Skip", "Skip", (picker) => {
    assert.deepEqual(ids(picker).slice(0, 2), ["light.zzz", "light.old_three"]);
    const row = picker.items.find(({ label }) => label === "light.zzz");
    assert.match(row!.detail!, /Renamed in Home Assistant/);
    assert.equal(picker.activeItems[0].label, "Skip");
    return "Escape";
  });
});

test("a new name that is disabled is told, and not offered", async () => {
  const host = missingHost(forum, {
    ...home,
    entities: [...home.entities, { id: "light.zzz", disabled: true }],
    entity_renames: { "light.old": "light.zzz" },
  });
  await host.run("Skip", "Skip", (picker) => {
    assert.match(
      picker.placeholder,
      /Renamed to light\.zzz, which is disabled/,
    );
    assert.ok(!ids(picker).includes("light.zzz"));
    return "Escape";
  });
});

test("an ignored one is still a question, and says that it is ignored", async () => {
  const host = missingHost(forum, home);
  host.ignored = ({ id }) => id === "light.old";
  await host.run("Skip", "Skip", "Skip", "Skip");
  assert.deepEqual(
    host.pickers.map(({ placeholder }) =>
      placeholder.includes("Ignored in Spook’s panel."),
    ),
    [false, false, true, false],
  );
});

test("a chosen device helps to find its entities, and fills in nothing", async () => {
  const text = `triggers:
  - trigger: state
    entity_id: sensor.gone_level
  - trigger: device
    device_id: abcdef
    domain: sensor
    type: battery_level
actions: []
`;
  const host = missingHost(text, {
    entities: [
      { id: "sensor.level" },
      { id: "sensor.far", device_id: "remote" },
    ],
    devices: [{ id: "remote", name: "Remote" }, { id: "other" }],
  });
  await host.run(
    "Skip",
    (picker) => {
      assert.deepEqual(ids(picker), ["sensor.level", "sensor.far"]);
      return "Back";
    },
    "remote",
    (picker) => {
      assert.deepEqual(ids(picker), ["sensor.far", "sensor.level"]);
      assert.equal(picker.activeItems[0].label, "Skip");
      return "Escape";
    },
  );
  assert.match(host.pickers[0].title, /^Device not in this home: abcdef/);
});

test("linked files keep line endings, anchors, tags and entity all or none", async () => {
  const text = `script:
  first:
    sequence:
      - action: light.turn_on
        target:
          entity_id: &lamp light.anchored
          area_id: 'old_room'
      - action: light.turn_on
        target: &room
          entity_id: light.old
          area_id: old_room
      - action: light.turn_off
        target: *room
      - action: light.turn_off
        target:
          entity_id: all
      - action: light.turn_off
        target: {entity_id: [light.old], label_id: old_label}
      - action: light.toggle
        target:
          entity_id: none
          floor_id: !secret floor
`.replaceAll("\n", "\r\n");
  const host = missingHost(text, { ...home, labels: [{ id: "on" }] }, "linked");
  await host.run("office", "on", "light.lamp");
  assert.equal(host.pickers.length, 3);
  assert.equal(
    host.text,
    text
      .replace("'old_room'", "'office'")
      .replace("[light.old]", "[light.lamp]")
      .replace("old_label", '"on"'),
  );
  assert.match(host.reviews[0].question, /Apply to the file\?/);
});

test("dashboards say in how many cards something is used", async () => {
  const text = `views:
  - badges:
      - light.old
    cards:
      - type: light
        entity: light.old
      - type: thermostat
        entity: climate.old
`;
  const host = missingHost(
    text,
    { entities: entities("light.lamp", "climate.hall") },
    "dashboard",
  );
  await host.run("light.lamp", "climate.hall");
  assert.match(
    host.pickers[0].placeholder,
    /^Used in 1 card and in 1 other place\./,
  );
  assert.equal(
    host.text,
    text
      .replaceAll("light.old", "light.lamp")
      .replace("climate.old", "climate.hall"),
  );
});

test("a hundred missing things take a hundred questions and one edit", async () => {
  const missing = Array.from(
    { length: 100 },
    (_, index) => "light.old_" + index,
  );
  const text = `triggers: []
actions:
  - action: light.turn_on
    target:
      entity_id:
${missing.map((id) => "        - " + id).join("\n")}
`;
  const host = missingHost(text, {
    entities: missing.map((id) => ({ id: id.replace("old", "new") })),
  });
  await host.run(...missing.map((id) => id.replace("old", "new")));
  assert.equal(host.pickers.length, 100);
  assert.equal(host.edits.length, 1);
  assert.equal(host.text, text.replaceAll("old", "new"));
});

test("broken YAML is told before any question", async () => {
  const host = missingHost(forum + "broken: [\n", home);
  await host.run();
  assert.deepEqual(host.pickers, []);
  assert.equal(host.warned.length, 1);
});

test("the questions are translated", async (context) => {
  useDutch(context);
  const host = missingHost(forum, home);
  await host.run("Overslaan", "Overslaan", "Escape");
  assert.equal(
    host.pickers[2].title,
    "Entiteit niet in dit huis: light.old · 3 van 4",
  );
  assert.match(
    host.pickers[2].placeholder,
    /^Gebruikt in 1 trigger, in 1 actie en in 1 template\./,
  );
});
