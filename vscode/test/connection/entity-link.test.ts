import assert from "node:assert/strict";
import test from "node:test";
import { entityLink } from "../../src/connection/entity-link.ts";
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
