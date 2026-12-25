import assert from "node:assert/strict";
import test from "node:test";

import { project } from "../../../src/editor/configuration/project.ts";
import { impact, projectHealth } from "../../../src/editor/copilot/impact.ts";

async function fixture() {
  const files: Record<string, string> = {
    "configuration.yaml":
      "automation: !include private.yaml\nscript: !include scripts.yaml\nscene: !include absent.yaml",
    "private.yaml":
      "- alias: Private\n  triggers: []\n  actions:\n    - action: script.private_outer\n    - action: script.private_outer",
    "scripts.yaml": `private_outer:
  sequence:
    - action: script.private_inner
private_inner:
  sequence:
    - action: notify.private
    - action: script.private_outer
private_self:
  sequence:
    - action: script.private_self
`,
  };
  const data = await project({
    async list() {
      return Object.keys(files).map((name) => ({ name, directory: false }));
    },
    async read(path) {
      return files[path];
    },
  });
  return { data, files };
}

test("impact distinguishes direct and indirect callers, deduplicates repeated sites and terminates on cycles", async () => {
  const { data, files } = await fixture();
  const path = "scripts.yaml";
  const result = impact(
    { data, path },
    files[path].indexOf("private_inner:") + 2,
  );
  assert.equal(result.target, "script");
  assert.equal(result.callers?.direct, 1);
  assert.equal(result.callers?.indirect, 1);
  assert.equal(result.callers?.automations, 1);
  assert.equal(result.callers?.otherFiles, 1);
  assert.equal(result.callers?.returnsToTarget, true);
  assert.equal(result.dependencies?.direct, 1);
  assert.equal(result.dependencies?.returnsToTarget, true);
  assert.doesNotMatch(JSON.stringify(result), /private|scripts\.yaml/i);
  const active = impact({ data, path: "private.yaml" }, 3);
  assert.equal(active.dependencies?.notificationScripts, 1);
  assert.equal(active.dependencies?.scripts, 2);
  assert.equal(
    impact({ data, path: "configuration.yaml" }, 0).status,
    "unavailable",
  );
});

test("project health separates load issues from review suggestions without exposing names", async () => {
  const { data } = await fixture();
  const health = projectHealth({ data, path: "configuration.yaml" });
  assert.equal(health.review.automationsWithoutId, 1);
  assert.equal(health.review.directSelfCalls, 1);
  assert.equal(health.loadChecks.unresolvedOrEmptyIncludes, 1);
  assert.deepEqual(health.activeFileEvidence, [
    { code: "include.unresolved", line: 3 },
  ]);
  assert.doesNotMatch(
    JSON.stringify(health),
    /private|absent\.yaml|scripts\.yaml/i,
  );
});
