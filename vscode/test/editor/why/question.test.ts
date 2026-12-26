import assert from "node:assert/strict";
import test from "node:test";

import { whyQuestion } from "../../../src/editor/why/question.ts";

test("the question follows what it is and how it is", () => {
  const asked: [string, string | undefined, string | undefined, string][] = [
    ["light.hall", "on", undefined, "Why Is This On?"],
    ["light.hall", "off", undefined, "Why Is This Off?"],
    ["light.hall", "unavailable", undefined, "Why Is This Unavailable?"],
    ["light.hall", undefined, undefined, "Why Did This Change?"],
    ["cover.blind", "open", undefined, "Why Is This Open?"],
    ["cover.blind", "closed", undefined, "Why Is This Closed?"],
    ["cover.blind", "opening", undefined, "Why Did This Change?"],
    ["lock.door", "locked", undefined, "Why Is This Locked?"],
    ["lock.door", "unlocked", undefined, "Why Is This Unlocked?"],
    ["binary_sensor.door", "on", "door", "Why Is This Open?"],
    ["binary_sensor.door", "off", "door", "Why Is This Closed?"],
    ["binary_sensor.lock", "on", "lock", "Why Is This Unlocked?"],
    ["binary_sensor.motion", "on", "motion", "Why Did This Change?"],
    ["binary_sensor.custom", "on", undefined, "Why Is This On?"],
    ["sensor.temperature", "21.5", "temperature", "Why Did This Change?"],
    ["script.evening", "on", undefined, "Why Did This Change?"],
  ];
  for (const [id, state, deviceClass, question] of asked)
    assert.equal(whyQuestion({ id, state, deviceClass }), question, id);
});
