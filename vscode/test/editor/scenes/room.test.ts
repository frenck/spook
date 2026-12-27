import assert from "node:assert/strict";
import test from "node:test";

import { leftOut } from "../../../src/editor/scenes/left-out.ts";
import {
  asItIsNow,
  besideTheRoom,
  roomNow,
} from "../../../src/editor/scenes/room.ts";

const state = (
  entity_id: string,
  value: string,
  attributes: Record<string, unknown> = {},
) => ({ entity_id, state: value, attributes });

const compare = (text: string, ...states: unknown[]) =>
  besideTheRoom(text, roomNow(states));

test("only what the scene says is compared", () => {
  const beside = compare(
    `name: Evening
entities:
  light.hall: "on"
  light.desk:
    state: "on"
    brightness: 90
`,
    state("light.hall", "on", { brightness: 255, color_mode: "brightness" }),
    state("light.desk", "on", { brightness: 180, color_temp_kelvin: 3000 }),
  );
  assert.equal(beside.compared, 2);
  assert.equal(
    beside.scene,
    'light.hall:\n  state: "on"\nlight.desk:\n  state: "on"\n  brightness: 90\n',
  );
  assert.equal(
    beside.room,
    'light.hall:\n  state: "on"\nlight.desk:\n  state: "on"\n  brightness: 180\n',
  );
});

test("a light that is off is off, whatever it remembers", () => {
  const beside = compare(
    `name: Night
entities:
  light.hall:
    state: "off"
    brightness: 90
    color_mode: hs
    hs_color: [10, 20]
  light.desk:
    state: "on"
    brightness: 90
`,
    state("light.hall", "off", { brightness: null }),
    state("light.desk", "off", { brightness: 90 }),
  );
  assert.match(beside.scene, /^light\.hall:\n {2}state: "off"\nlight\.desk/);
  // It holds the brightness of when it was on.
  assert.match(beside.room, /light\.desk:\n {2}state: "off"\n$/);
});

test("a color in other words is no difference", () => {
  const beside = compare(
    `name: Evening
entities:
  light.hall:
    state: "on"
    color_mode: color_temp
    color_temp_kelvin: 2700
    rgb_color: [255, 167, 88]
    xy_color: [0.5, 0.4]
`,
    state("light.hall", "on", {
      color_mode: "color_temp",
      color_temp_kelvin: 2700,
      rgb_color: [255, 166, 87],
    }),
  );
  assert.equal(beside.scene, beside.room);
});

test("a cover halfway is a difference only when the scene says how far", () => {
  const now = state("cover.blind", "open", { current_position: 50 });
  const plain = compare("name: Day\nentities:\n  cover.blind: open\n", now);
  assert.equal(plain.scene, plain.room);

  const far = compare(
    "name: Day\nentities:\n  cover.blind:\n    state: open\n    current_position: 100\n",
    now,
  );
  assert.match(far.scene, /current_position: 100/);
  assert.match(far.room, /current_position: 50/);
});

test("the same number written in another way is no difference", () => {
  const { scene, room } = compare(
    `name: Day
entities:
  input_number.volume: 21
  light.hall: {state: true, brightness: "90"}
`,
    state("input_number.volume", "21.0"),
    state("light.hall", "on", { brightness: 90 }),
  );
  assert.equal(scene, room);
});

test("what cannot be compared is said, and is not a difference", () => {
  const { scene, room, compared } = compare(
    `name: Day
entities:
  light.away: "on"
  light.gone: "on"
  sensor.power: 12
  light.sofa:
    state: { value: "on" }
`,
    state("light.away", "unavailable"),
    state("light.sofa", "on"),
    state("sensor.power", "80"),
  );
  assert.equal(compared, 0);
  assert.equal(scene, room);
  assert.equal(
    scene,
    `# light.away: Not compared. It is unavailable now.
# light.gone: Not compared. It has no state now.
# sensor.power: Not compared. A scene cannot set this.
# light.sofa: Not compared. A scene cannot set this.
`,
  );
});

test("a scene of 200 entities has every one of them on both sides", () => {
  const ids = Array.from({ length: 200 }, (_, index) => `switch.plug_${index}`);
  const text =
    "name: All\nentities:\n" + ids.map((id) => `  ${id}: "on"\n`).join("");
  const { scene, room, compared } = compare(
    text,
    ...ids.map((id, index) => state(id, index % 2 ? "on" : "off")),
  );
  assert.equal(compared, 200);
  for (const side of [scene, room])
    assert.equal(side.match(/^switch\./gm)?.length, 200);
  assert.equal(room.match(/state: "off"/g)?.length, 100);
});

test("a cover halfway is taken over with how far it is open", () => {
  const raw = [
    state("cover.blind", "open", {
      current_position: 40,
      current_tilt_position: null,
      friendly_name: "Blind",
    }),
  ];
  assert.deepEqual(asItIsNow("cover.blind", raw, { state: "closed" }), {
    state: "open",
    current_position: 40,
  });
});

test("taking over a light leaves out what it remembers", () => {
  const raw = [state("light.hall", "off", { brightness: 90 })];
  const entry = { state: "on", brightness: 90, color_mode: "hs" };
  assert.deepEqual(asItIsNow("light.hall", raw, entry), { state: "off" });
  assert.equal(
    asItIsNow("light.hall", [state("light.hall", "unavailable")], entry),
    undefined,
  );
});

test("what is left out is named with the reason, and nothing is not mentioned", () => {
  const room = roomNow([
    state("sensor.power", "12"),
    state("binary_sensor.door", "on"),
    state("button.bell", "unknown"),
    state("light.away", "unavailable"),
    state("cover.blind", "open"),
  ]);
  assert.equal(leftOut([], room), undefined);
  assert.equal(
    leftOut(["sensor.power", "binary_sensor.door"], room),
    "Left out: 2 sensors. A scene cannot set them.",
  );
  assert.equal(
    leftOut(["button.bell"], room),
    "Left out: 1 button. A scene cannot set it.",
  );
  assert.equal(
    leftOut(["light.away", "switch.gone", "cover.blind"], room),
    "Left out, unavailable now: light.away. Left out, without a state now: switch.gone. Left out: cover.blind. Spook captures only lights and switches.",
  );
});
