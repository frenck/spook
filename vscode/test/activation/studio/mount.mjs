import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

import { checkGitWorkspace } from "./git.mjs";

async function checkVolume(root, volume, browser, run) {
  const folder = mkdtempSync(join(volume, "spook-mounted-"));
  try {
    assert.notEqual(
      statSync(folder).dev,
      statSync(root).dev,
      "The mounted workspace must be on a different device from the Studio test root",
    );
    await checkGitWorkspace(folder, browser, run);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// Mount only a new test image, never an existing drive under /Volumes.
async function checkMacVolume(root, browser, run) {
  const scratch = mkdtempSync(join(root, "spook-image-"));
  const image = join(scratch, "workspace.dmg");
  const volume = join(scratch, "volume");
  const disk = (...args) =>
    execFileSync("/usr/bin/hdiutil", [...args, "-quiet"], { stdio: "pipe" });
  function cleanup() {
    if (existsSync(volume) && statSync(volume).dev !== statSync(root).dev) {
      try {
        disk("detach", volume);
      } catch {
        // A cancelled Studio run may still have the test files open.
        disk("detach", volume, "-force");
      }
    }
    rmSync(scratch, { recursive: true, force: true });
  }
  function interrupted(signal) {
    cleanup();
    process.kill(process.pid, signal);
  }
  process.once("SIGINT", interrupted);
  process.once("SIGTERM", interrupted);
  try {
    disk("create", "-size", "32m", "-fs", "HFS+", "-nospotlight", image);
    disk("attach", image, "-nobrowse", "-noautoopen", "-mountpoint", volume);
    await checkVolume(root, volume, browser, run);
  } finally {
    process.off("SIGINT", interrupted);
    process.off("SIGTERM", interrupted);
    cleanup();
  }
}

export async function checkMount(root, browser, run) {
  if (process.platform === "darwin") {
    await checkMacVolume(root, browser, run);
    console.log(
      "Verified Studio YAML save, Git diff and undo on a macOS disk image",
    );
    return;
  }
  if (process.platform !== "linux") {
    console.log("Skipping the separate workspace outside Linux and macOS");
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
  await checkVolume(root, "/dev/shm", browser, run);
  console.log("Verified Studio YAML save, Git diff and undo on /dev/shm");
}
