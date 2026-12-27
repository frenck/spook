import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { reportHost } from "./host-report.mjs";

function temporarySummary(t) {
  const directory = mkdtempSync(join(tmpdir(), "spook-host-report-"));
  const previous = process.env.GITHUB_STEP_SUMMARY;
  t.after(() => {
    if (previous === undefined) delete process.env.GITHUB_STEP_SUMMARY;
    else process.env.GITHUB_STEP_SUMMARY = previous;
    rmSync(directory, { recursive: true, force: true });
  });
  const summary = join(directory, "summary.md");
  writeFileSync(summary, "");
  process.env.GITHUB_STEP_SUMMARY = summary;
  return summary;
}

test("desktop and Studio append their tested versions to the step summary", (t) => {
  const summary = temporarySummary(t);
  reportHost("Desktop offline editing", "1.2.3", "1.105.0-insider");
  reportHost("Studio Code Server", "1.2.3", "1.104.2", "4.104.1");

  assert.equal(
    readFileSync(summary, "utf8"),
    "- **Desktop offline editing** passed with Spook 1.2.3 · VS Code 1.105.0-insider\n" +
      "- **Studio Code Server** passed with Spook 1.2.3 · VS Code 1.104.2 · code-server 4.104.1\n",
  );
});

test("no version field can inject another summary line", (t) => {
  const summary = temporarySummary(t);
  for (const index of [0, 1, 2]) {
    const versions = ["1.2.3", "1.104.2", "4.104.1"];
    versions[index] += "\n- **Injected** passed";
    assert.throws(
      () => reportHost("Studio Code Server", ...versions),
      /Missing or invalid tested host version/,
    );
  }
  assert.equal(readFileSync(summary, "utf8"), "");
});

test("without GITHUB_STEP_SUMMARY reporting skips validation and writing", (t) => {
  const summary = temporarySummary(t);
  delete process.env.GITHUB_STEP_SUMMARY;
  reportHost("Desktop offline editing", "1.2.3", "stable");
  assert.equal(readFileSync(summary, "utf8"), "");
});
