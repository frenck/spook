import assert from "node:assert/strict";
import test from "node:test";

import {
  misfitDetail,
  misfitText,
  neverCounted,
  type Usage,
  usedByLine,
  type UserKind,
} from "../../../src/editor/used-by/words.ts";

function line(usage: Partial<Usage> = {}, ...kinds: (UserKind | "misfit")[]) {
  return usedByLine({
    kind: "script",
    self: false,
    failed: false,
    onlyFiles: false,
    gaps: [],
    doubts: [],
    users: kinds.map((kind) =>
      kind === "misfit"
        ? { kind: "automation", misfit: true }
        : { kind, misfit: false },
    ),
    ...usage,
  });
}

test("counts everybody by what they are", () => {
  assert.equal(
    line({}, "script", "automation", "automation"),
    "Called by 2 automations and 1 script",
  );
  assert.equal(
    line({ kind: "blueprint" }, "automation"),
    "Used by 1 automation",
  );
  assert.equal(
    line({ kind: "macro" }, "macro", "template"),
    "Used by 1 template entity and 1 macro",
  );
});

test("says how many no longer fit", () => {
  assert.equal(
    line({}, "automation", "misfit", "misfit"),
    "Called by 3 automations · 2 no longer fit",
  );
  assert.equal(line({}, "misfit"), "Called by 1 automation · 1 no longer fits");
});

test("nobody, not read and only the files are three answers", () => {
  assert.equal(line(), "Nobody calls this script");
  assert.equal(line({ failed: true }), "Could not read who calls this script");
  assert.equal(
    line({ onlyFiles: true }),
    "No callers found · only the files were counted",
  );
  assert.equal(
    line({ onlyFiles: true }, "script"),
    "Called by 1 script · only the files were counted",
  );
});

test("never says nobody when something was left out", () => {
  const gaps = ["Home Assistant has more YAML than it could send at once."];
  assert.equal(line({ gaps }), "No callers found · not everything was read");
  assert.equal(
    line({ gaps }, "automation"),
    "Called by 1 automation · not everything was read",
  );
  // What nobody can count only matters for the word nobody.
  const doubts = ["2 template helpers"];
  assert.equal(
    line({ kind: "macro", doubts }),
    "No uses found · not everything was read",
  );
  assert.equal(line({ kind: "macro", doubts }, "macro"), "Used by 1 macro");
});

test("a script that only calls itself has no other callers", () => {
  assert.equal(line({ self: true }), "Only this script calls itself");
  assert.equal(line({ self: true }, "automation"), "Called by 1 automation");
});

test("a warning has the name of the input and of who fills it in", () => {
  assert.equal(
    misfitText("blueprint", { reason: "gone", name: "motion" }, [
      "Hall",
      "Attic",
    ]),
    "This blueprint no longer has the input “motion”. Still filled in by Hall and Attic.",
  );
  assert.equal(
    misfitText("script", { reason: "missing", name: "room" }, ["Hall"]),
    "This script now requires “room”. Not sent by Hall.",
  );
  assert.match(
    misfitText(
      "script",
      { reason: "missing", name: "room" },
      Array.from({ length: 9 }, (_, index) => "A" + index),
    ),
    /A4,? and 4 more\.$/,
  );
});

test("a script and a macro say what is never counted", () => {
  assert.ok(neverCounted("script").join().includes("template"));
  assert.ok(neverCounted("macro").join().includes("template"));
  assert.deepEqual(neverCounted("blueprint"), []);
});

test("next to a name, only says what is wrong there", () => {
  assert.deepEqual(
    (["gone", "missing", "moved", "extra"] as const).map((reason) =>
      misfitDetail({ reason, name: "room" }),
    ),
    [
      "Still gives “room”.",
      "Does not give “room”.",
      "Gives “room” by its old place.",
      "Gives too many arguments.",
    ],
  );
});
