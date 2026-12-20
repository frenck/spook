import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { checkGitWorkspace } from "./git.mjs";

// Exercise an existing separate filesystem without mounting anything.
export async function checkMount(root, browser, run) {
  if (process.platform !== "linux") {
    console.log("Skipping the separate /dev/shm workspace outside Linux");
    return;
  }
  if (
    !process.env.GITHUB_ACTIONS &&
    (!existsSync("/dev/shm") || statSync("/dev/shm").dev === statSync(root).dev)
  ) {
    console.log(
      "Skipping mounted workspace because no separate /dev/shm is available",
    );
    return;
  }
  const folder = mkdtempSync(join("/dev/shm", "spook-mounted-"));
  try {
    assert.notEqual(
      statSync(folder).dev,
      statSync(root).dev,
      "The mounted workspace must be on a different device from the Studio test root",
    );
    await checkGitWorkspace(folder, browser, run);
    console.log("Verified Studio YAML save, Git diff and undo on /dev/shm");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
