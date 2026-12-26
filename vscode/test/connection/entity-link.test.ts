import assert from "node:assert/strict";
import test from "node:test";

import { editorLink, entityLink } from "../../src/connection/entity-link.ts";
import { studioHome } from "../../src/connection/home.ts";

const base = "https://home.example.test/ha";
const device = "1234567890abcdef1234567890abcdef";

test("Home Assistant links preserve a reverse-proxy prefix and use the frontend search parameter", () => {
  assert.equal(
    entityLink(base, "entity", "sensor.hall"),
    base + "/config/entities?search=sensor.hall",
  );
  assert.equal(
    entityLink(base, "helper", "input_number.hall"),
    base + "/config/helpers?search=input_number.hall",
  );
  assert.equal(
    entityLink(base, "device", device),
    base + "/config/devices/device/" + device,
  );
});

test("reject invalid IDs, credentials and the Studio profile sentinel", () => {
  for (const id of [
    "../light.hall",
    "light.hall?extra",
    "light.hall#",
    "sensor.bad/path",
    "light.",
    "light." + "a".repeat(250),
  ])
    assert.throws(() => entityLink(base, "entity", id));
  for (const id of ["../", "", device + "/", device + "?", "g".repeat(32)])
    assert.throws(() => entityLink(base, "device", id));
  for (const home of [
    studioHome,
    "https://secret@home.example.test/",
    "file:///tmp/",
  ])
    assert.throws(() => entityLink(home, "entity", "sensor.hall"));
});

test("the editor of Home Assistant is addressed by the saved key, whatever is in it", () => {
  assert.equal(
    editorLink(base, "automation", "1700000000000"),
    base + "/config/automation/edit/1700000000000",
  );
  assert.equal(
    editorLink(base, "script", "good_night"),
    base + "/config/script/edit/good_night",
  );
  assert.equal(
    editorLink(base, "automation", "../hall ?#%"),
    base + "/config/automation/edit/..%2Fhall%20%3F%23%25",
  );
  for (const key of ["", " ", ".", ".."])
    assert.throws(() => editorLink(base, "automation", key));
  assert.throws(() => editorLink(studioHome, "automation", "hall"));
});
