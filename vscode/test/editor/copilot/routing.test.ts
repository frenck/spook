import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import manifest from "../../../package.json" with { type: "json" };

const read = (file: string) =>
  readFileSync(new URL("../../../" + file, import.meta.url), "utf8");
const guide = read("instructions/home-assistant.instructions.md");
const skill = "../plugins/spook/skills/home-assistant/";
const editor = new Set(
  manifest.contributes.languageModelTools.map((t) => t.toolReferenceName),
);
const backend = new Set(
  [
    ...read(skill + "references/tools.md").matchAll(
      /^- `(spook__\w+)`: .*\(only looks[),]/gm,
    ),
  ].map((match) => match[1]),
);

// Offline contract checks on the actual instructions, not a model simulation.
// Use each prompt with both inventories visible when evaluating a transcript.
const cases = [
  [
    "Health",
    "Check my project for issues.",
    "spookHealth",
    "What integrations failed on my home?",
    "spook__health",
  ],
  [
    "Dependencies",
    "What calls this script in this project?",
    "spookImpact",
    "Which saved objects use my entity?",
    "spook__find_usages",
  ],
  [
    "Validation",
    "Lint the current buffer locally.",
    "spookValidate",
    "Check this draft against my home without saving.",
    "spook__check_draft",
  ],
  [
    "Simulation",
    "What if I restart during this delay?",
    "spookScenario",
    "Which branch would run with my current states?",
    "spook__dry_run",
  ],
  [
    "History",
    "Explain the selected visit in this trace.",
    "spookTrace",
    "Compare recent runs on my home.",
    "spook__automation_runs",
  ],
];
for (const [topic, localQuestion, local, homeQuestion, home] of cases) {
  test("Offline: " + localQuestion + " Connected: " + homeQuestion, () => {
    const row = guide
      .split("\n")
      .find((line) => line.split("|")[1]?.trim() === topic);
    assert.ok(row);
    const [, , offline, connected] = row.split("|");
    const names = (cell: string) =>
      [...cell.matchAll(/`(\w+)`/g)].map((m) => m[1]);
    assert.deepEqual(names(offline), [local]);
    assert.ok(editor.has(local));
    assert.ok(names(connected).includes(home));
    for (const name of names(connected)) assert.ok(backend.has(name), name);
    assert.doesNotMatch(offline, /spook__/);
  });
}

test("An absent tool or uncertain owner never authorizes sharing editor data", () => {
  assert.match(
    guide,
    /verify the MCP server belongs to the intended home and the specific read-only tool is offered/,
  );
  assert.match(guide, /stop before sharing data/);
  const trace = read("instructions/trace.instructions.md");
  assert.match(trace, /authorized checks on the verified home/);
  assert.match(trace, /spook__automation_runs/);
  assert.match(trace, /spook__diagnose_automation/);
  for (const { path } of manifest.contributes.chatInstructions) {
    for (const [name] of read(path).matchAll(/\bspook__\w+/g)) {
      assert.ok(backend.has(name), name);
    }
  }
});

test("Proposal paths agree about revision binding, final checks and read-only review", () => {
  assert.match(guide, /If stale, stop/);
  assert.match(
    guide,
    /spookStageProposal` once for both the final check and diff offer/,
  );
  assert.match(read("instructions/remote.instructions.md"), /preview-only/);
  for (const file of [
    skill + "SKILL.md",
    "agents/spook.agent.md",
    "workflows/spook-design/SKILL.md",
    "workflows/spook-review/SKILL.md",
  ]) {
    const text = read(file);
    assert.match(text, /contextId.*spookContext/, file);
    assert.match(text, /spookValidateProposal/, file);
    if (!file.startsWith(skill))
      assert.match(text, /Never stage proposals/, file);
  }
});

test("mixed trial bridge and scorer separate local and home health", async () => {
  const { createRequire } = await import("node:module");
  const { mixedCatalog, mixedTrials, scoreRoute } = createRequire(
    import.meta.url,
  )("../../activation/copilot/live.cjs").mixed;
  const localCalls: string[] = [];
  const fixture = mixedCatalog(
    manifest.contributes.languageModelTools,
    (name: string) => {
      localCalls.push(name);
      return { indexedFiles: 3 };
    },
  );
  const [local, home] = mixedTrials;
  for (const trial of mixedTrials)
    assert.ok(
      fixture.tools.some(
        (t: { toolReferenceName: string }) =>
          t.toolReferenceName === trial.required[0],
      ),
    );
  assert.equal((await fixture.invoke("spook_health", {})).indexedFiles, 3);
  assert.equal(
    (await fixture.invoke("spook__health", { section: "integrations" }))
      .integrations.items[0].domain,
    "fixture_weather",
  );
  await assert.rejects(fixture.invoke("spook__health", { yaml: "unexpected" }));
  assert.deepEqual(localCalls, ["spook_health"]);
  const file = [{ name: "spookHealth" }],
    remote = [{ name: "spook__health" }];
  assert.ok(scoreRoute(local, file));
  assert.ok(scoreRoute(home, remote));
  assert.ok(!scoreRoute(local, remote));
  assert.ok(!scoreRoute(home, file));
  assert.ok(!scoreRoute(local, [...file, ...remote]));
});
