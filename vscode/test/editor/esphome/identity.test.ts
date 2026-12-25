import assert from "node:assert/strict";
import test from "node:test";

import { nodeName } from "../../../src/editor/esphome/identity.ts";

test("read only the top-level ESPHome name alongside unrelated tags", () => {
  assert.equal(
    nodeName(`esphome:
  name: "hall-light" # device
  friendly_name: Hall
  name_add_mac_suffix: false
wifi:
  password: !secret wifi_password
sensor: !include sensors.yaml
`),
    "hall-light",
  );
  assert.equal(nodeName("esphome: {name: a}"), "a");
  assert.equal(
    nodeName("esphome: {name: " + "a".repeat(31) + "}"),
    "a".repeat(31),
  );
});

test("resolve simple local substitutions in the name only", () => {
  const local =
    "substitutions:\n  node_name: lamp\n  room: hall\n  password: !secret wifi\n";
  assert.equal(nodeName(local + "esphome:\n  name: ${node_name}"), "lamp");
  assert.equal(nodeName(local + "esphome:\n  name: $node_name"), "lamp");
  assert.equal(
    nodeName(local + "esphome:\n  name: '$room-${node_name}-2'"),
    "hall-lamp-2",
  );
});

test("decline ambiguous, dynamic or externally supplied identities", () => {
  for (const yaml of [
    "",
    "name: lamp",
    "nested: {esphome: {name: lamp}}",
    "esphome: {friendly_name: lamp}",
    "esphome: {name: lamp, name: other}",
    "esphome: {name: lamp}\nesphome: {name: lamp}",
    "esphome: {name: lamp}\n---\nother: true",
    "esphome: {name: lamp}\nbroken: [",
    "esphome: !include device.yaml",
    "esphome: {name: !secret lamp}",
    "esphome: {name: !override lamp}",
    "esphome: {name: lamp, name_add_mac_suffix: true}",
    "esphome: {name: lamp, name_add_mac_suffix: $flag}",
    "esphome: {name: lamp}\npackages: !include common.yaml",
    "<<: !include common.yaml\nesphome: {name: lamp}",
    "esphome: {name: lamp, <<: {name_add_mac_suffix: true}}",
    "esphome: {name: lamp, $key: true}",
    "device: &id lamp\nesphome: {name: *id}",
    "esphome: {name: $missing}",
    "substitutions: {id: !secret lamp}\nesphome: {name: $id}",
    "substitutions: {id: $other, other: lamp}\nesphome: {name: $id}",
    "substitutions: {id: lamp, id: other}\nesphome: {name: $id}",
  ]) {
    assert.equal(nodeName(yaml), undefined, yaml);
  }
});

test("decline invalid names and non-string values", () => {
  for (const name of [
    "",
    "false",
    "on",
    "42",
    "[lamp]",
    "Lamp",
    "a b",
    "a.local",
    "-a",
    "a-",
    "a".repeat(32),
  ]) {
    assert.equal(nodeName("esphome:\n  name: " + name), undefined, name);
  }
});
