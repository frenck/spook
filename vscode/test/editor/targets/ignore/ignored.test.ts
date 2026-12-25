import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../../src/connection/session.ts";
import {
  readAnswers,
  uses,
  verdict,
} from "../../../../src/editor/targets/ignore/ignored.ts";
import { readIgnored } from "../../../../src/editor/targets/ignore/read-ignored.ts";

const lamp = { finds: "entity", id: "light.old_lamp" } as const;
const isSaved = () => true;
const notSaved = () => false;

function answered(finding: object = {}, item: object = {}, off: object[] = []) {
  return readAnswers({
    switched_off: off,
    items: [
      {
        kind: "automation",
        key: "hall",
        excluded: false,
        findings: [
          {
            finds: "entity",
            issue_id: "one",
            ids: ["light.old_lamp", "switch.garage"],
            ignored: true,
            until: null,
            ...finding,
          },
        ],
        ...item,
      },
    ],
  }).get("automation:hall");
}

test("only what the panel ignores goes quiet, and only for the same thing", () => {
  const answer = answered();
  assert.equal(verdict(answer, lamp, isSaved).state, "ignored");
  // Something new is not in the finding, and a state is not an entity.
  const others = [
    { finds: "entity", id: "light.new" },
    { finds: "device", id: "light.old_lamp" },
  ] as const;
  for (const other of others)
    assert.deepEqual(verdict(answer, other, isSaved), {
      state: "shown",
      finding: undefined,
    });
  assert.equal(verdict(undefined, lamp, isSaved).state, "shown");
});

test("a finding that is not ignored shows, also next to an older one that is", () => {
  const open = verdict(answered({ ignored: false }), lamp, isSaved);
  assert.equal(open.state === "shown" && open.finding?.issue, "one");

  const row = { finds: "entity", ids: ["light.old_lamp"], until: null };
  const both = answered(undefined, {
    findings: [
      { ...row, issue_id: "old", ignored: true },
      { ...row, issue_id: "new", ignored: false },
    ],
  });
  const found = verdict(both, lamp, isSaved);
  assert.equal(found.state === "shown" && found.finding?.issue, "new");
});

test("a rule that is off and an item left out keep quiet about what is saved", () => {
  const rule_id = "automation_unknown_entity_references";
  const off = [{ kind: "automation", finds: "entity", rule_id }];
  const without = answered(undefined, { findings: [] }, off);
  assert.deepEqual(verdict(without, lamp, isSaved), {
    state: "off",
    rule: rule_id,
  });
  assert.equal(verdict(without, lamp, notSaved).state, "shown");
  // Another rule is still on.
  assert.equal(
    verdict(without, { finds: "area", id: "attic" }, isSaved).state,
    "shown",
  );

  const excluded = answered(undefined, { findings: [], excluded: true });
  assert.equal(verdict(excluded, lamp, isSaved).state, "excluded");
  assert.equal(verdict(excluded, lamp, notSaved).state, "shown");
});

test("a kind of finding or item from a later Spook is left out, a broken answer is not believed", () => {
  assert.deepEqual(answered({ finds: "ghost" })?.findings, []);
  assert.equal(
    readAnswers({
      switched_off: [],
      items: [{ kind: "helper", key: "a", excluded: false, findings: [] }],
    }).size,
    0,
  );
  assert.equal(
    answered({ until: "2027-01-01T08:00:00+00:00" })?.findings[0].until,
    Date.UTC(2027, 0, 1, 8),
  );

  for (const broken of [null, {}, { items: [] }, { switched_off: [] }])
    assert.throws(() => readAnswers(broken));
  assert.throws(() => answered({ ignored: "yes" }));
  assert.throws(() => answered({ ids: [1] }));
  assert.throws(() => answered(undefined, { excluded: undefined }));
});

test("a name counts when it stands alone", () => {
  const text =
    "a: light.old\nb: [light.old, light.old_lamp]\nc: \"{{ states('light.old') }}\"\nd: my_light.old";
  assert.equal(uses(text, "light.old"), 3);
  assert.equal(uses(text, "light.other"), 0);
  assert.equal(uses(text, ""), 0);
});

test("a home with thousands of items is asked in parts that it answers", async () => {
  const sizes: number[] = [];
  const remote = {
    client: {
      async request(_: string, { items }: { items: object[] }) {
        sizes.push(items.length);
        return { switched_off: [], items: [] };
      },
    },
  } as unknown as Remote;
  const items = Array.from({ length: 12_000 }, (_, at) => ({
    kind: "automation" as const,
    key: String(at),
  }));
  const answers = await readIgnored(remote, items);
  assert.deepEqual(sizes, [5000, 5000, 2000]);
  // What the home does not know has an answer too, so nobody asks again.
  assert.equal(answers.size, 12_000);
  assert.deepEqual(answers.get("automation:7")?.findings, []);
});
