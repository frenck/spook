import assert from "node:assert/strict";
import test from "node:test";

import {
  type Call,
  type Contract,
  newMisfits,
} from "../../../src/editor/used-by/fit.ts";

// `name!` has to be there. The rest may be left out.
function contract(...asks: string[]): Contract {
  return {
    asks: asks.map((ask) => ({
      name: ask.replace("!", ""),
      required: ask.endsWith("!"),
    })),
  };
}

function names(...given: string[]): Call {
  return { names: given, positions: 0 };
}

function places(positions: number, ...given: string[]): Call {
  return { names: given, positions };
}

function misfits(before: Contract, now: Contract, ...calls: Call[]) {
  return newMisfits(before, now, calls).map(
    ({ reason, name }) => reason + " " + name,
  );
}

test("a removed or renamed name no longer fits who still sends it", () => {
  const before = contract("room", "level");
  assert.deepEqual(misfits(before, contract("level"), names("room")), [
    "gone room",
  ]);
  assert.deepEqual(misfits(before, contract("area", "level"), names("room")), [
    "gone room",
  ]);
  assert.deepEqual(misfits(before, contract("level"), names("level")), []);
});

test("a new requirement no longer fits who does not send it", () => {
  const before = contract("room", "level");
  assert.deepEqual(misfits(before, contract("room!", "level"), names()), [
    "missing room",
  ]);
  assert.deepEqual(
    misfits(before, contract("room!", "level"), names("room")),
    [],
  );
  assert.deepEqual(
    misfits(before, contract("room", "level", "new!"), names()),
    ["missing new"],
  );
});

test("a rename of something required says both sides", () => {
  assert.deepEqual(
    misfits(contract("room!"), contract("area!"), names("room")),
    ["gone room", "missing area"],
  );
});

test("what did not fit before the change is not new", () => {
  assert.deepEqual(
    misfits(contract("room!"), contract("room!", "level"), names("typo")),
    [],
  );
});

test("nobody knows what is missing when a template fills it in", () => {
  const call = { ...names(), open: true };
  assert.deepEqual(misfits(contract(), contract("room!"), call), []);
});

test("by position, only the place counts and not the name", () => {
  const before = contract("room!", "level");
  // Another name in the same place still gets the same value.
  assert.deepEqual(misfits(before, contract("area!", "level"), places(2)), []);
  assert.deepEqual(misfits(before, contract("room!"), places(2)), [
    "gone level",
  ]);
  assert.deepEqual(misfits(before, contract("level", "room!"), places(1)), [
    "moved room",
  ]);
  assert.deepEqual(
    misfits(before, contract("room!", "level", "new!"), places(2)),
    ["missing new"],
  );
});

test("removing the first argument moves the ones behind it", () => {
  assert.deepEqual(
    misfits(contract("room!", "level!"), contract("level!"), places(2)),
    ["gone room", "moved level"],
  );
});

test("a macro with varargs or kwargs takes whatever is left", () => {
  const open = { ...contract("room!"), anyPosition: true, anyName: true };
  assert.deepEqual(
    misfits(contract("room!", "level"), open, places(1, "level")),
    [],
  );
  assert.deepEqual(misfits(open, contract("room!"), places(3)), ["extra "]);
  assert.deepEqual(misfits(open, contract("room!"), places(1, "colour")), [
    "gone colour",
  ]);
});
