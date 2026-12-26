import assert from "node:assert/strict";
import test from "node:test";

import type { SearchFile } from "../../../src/editor/search/home-search.ts";
import { readAnswers } from "../../../src/editor/targets/ignore/ignored.ts";
import { auditTargets } from "../../../src/editor/targets/target-audit.ts";
import { targetRegistry } from "../../../src/editor/targets/target-registry.ts";

const inventory = {
  registry: targetRegistry({ entities: [{ id: "sensor.idle" }] }),
  states: new Map(),
};
function card(key: string, id: string): SearchFile {
  return {
    ref: { kind: "dashboard", id: key },
    key,
    text:
      "views:\r\n  - cards:\r\n      - type: entity\r\n        entity: '" +
      id +
      "'\r\n",
  };
}

test("audit uses open buffers and puts repairs before availability notes", async () => {
  const saved = {
    files: [card("first", "sensor.missing"), card("second", "sensor.dead")],
    truncated: true,
  };
  const result = await auditTargets(
    saved,
    [card("first", "sensor.idle"), { ...card("third", ""), text: "[" }],
    inventory,
    () => false,
  );
  assert.equal(result?.skipped, 1);
  assert.equal(result?.truncated, true);
  assert.deepEqual(
    result?.findings.map(({ issue, line, column }) => [
      issue.status,
      issue.ref.id,
      line,
      column,
    ]),
    [
      ["missing", "sensor.dead", 3, 17],
      ["inactive", "sensor.idle", 3, 17],
    ],
  );
});
test("cancelled audits do not report stale results", async () => {
  assert.equal(
    await auditTargets(
      { files: [card("first", "light.lamp")], truncated: false },
      [],
      inventory,
      () => true,
    ),
    undefined,
  );
});

test("a full audit is limited, not partly read", async () => {
  const many = (count: number) => ({
    files: Array.from({ length: count }, (_, i) =>
      card("board-" + i, "sensor.gone_" + i),
    ),
    truncated: false,
  });
  const full = await auditTargets(many(1001), [], inventory, () => false);
  assert.equal(full?.findings.length, 1000);
  assert.equal(full?.limited, true);
  assert.equal(full?.truncated, false);

  const fits = await auditTargets(many(1000), [], inventory, () => false);
  assert.equal(fits?.findings.length, 1000);
  assert.equal(fits?.limited, false);
});

function panel(key: string, ids: string[], more: object = {}) {
  return readAnswers({
    switched_off: [],
    items: [
      {
        kind: "dashboard",
        key,
        excluded: false,
        findings: [
          { finds: "entity", issue_id: "one", ids, ignored: true, until: null },
        ],
        ...more,
      },
    ],
  });
}

test("what the panel ignores is not counted, what is new or elsewhere is", async () => {
  const saved = {
    files: [card("first", "light.old"), card("second", "light.old")],
    truncated: false,
  };
  const names = async (
    answers: ReturnType<typeof panel>,
    open: SearchFile[] = [],
  ) => {
    const audit = await auditTargets(
      saved,
      open,
      inventory,
      () => false,
      answers,
    );
    return [audit!.findings, audit!.ignored].map((list) =>
      list.map(({ file, issue }) => file.key + " " + issue.ref.id),
    );
  };
  const answers = panel("first", ["light.old"]);
  assert.deepEqual(await names(answers), [
    ["second light.old"],
    ["first light.old"],
  ]);
  assert.deepEqual(await names(answers, [card("first", "light.new")]), [
    ["first light.new", "second light.old"],
    [],
  ]);

  // Left out as a whole: only what the home has too is quiet.
  const skipped = panel("first", [], { excluded: true, findings: [] });
  assert.deepEqual(await names(skipped), [
    ["second light.old"],
    ["first light.old"],
  ]);
  assert.deepEqual(await names(skipped, [card("first", "light.new")]), [
    ["first light.new", "second light.old"],
    [],
  ]);
});

test("ignored findings do not fill the list", async () => {
  const names = Array.from({ length: 1500 }, (_, i) => "board-" + i);
  const files = names.map((name) => card(name, "light.old"));
  const audit = await auditTargets(
    { files, truncated: false },
    [],
    inventory,
    () => false,
    new Map(names.flatMap((name) => [...panel(name, ["light.old"])])),
  );
  assert.equal(audit?.limited, false);
  assert.equal(audit?.findings.length, 0);
  assert.equal(audit?.ignored.length, 1500);
});
