import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

// Use the separate tmpfs mount on Linux runners. Other hosts exercise the
// same code-server workspace and Git workflow in the disposable test root.
export async function checkGit(root, browser, run) {
  const mounted =
    process.platform === "linux" &&
    existsSync("/dev/shm") &&
    statSync("/dev/shm").dev !== statSync(root).dev;
  const folder = mkdtempSync(join(mounted ? "/dev/shm" : root, "spook-git-"));
  function git(...args) {
    return execFileSync("git", args, {
      cwd: folder,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: folder,
        GIT_CONFIG_NOSYSTEM: "1",
        LC_ALL: "C",
      },
    });
  }
  try {
    const file = join(folder, "routines.yaml");
    const original =
      "# Keep this comment\n- alias: Garden light\n  triggers: []\n  actions: []\n";
    writeFileSync(
      join(folder, "configuration.yaml"),
      "automation: !include routines.yaml\n",
    );
    writeFileSync(file, original);
    git("init", "--quiet", "--template=");
    // The disposable index is our diff baseline. No identity or commit needed.
    git("add", "--", "configuration.yaml", "routines.yaml");
    const diff = () => git("diff", "--no-color", "--unified=0", "--");
    assert.equal(diff(), "");
    await run(
      browser,
      async (page) => {
        await page
          .getByRole("button", { name: "Keep Offline", exact: true })
          .click();
        const { keyboard } = page;
        const picker = page.locator(".quick-input-widget");
        await keyboard.press("ControlOrMeta+p");
        await picker.locator("input").first().fill("configuration.yaml");
        await picker
          .locator(".monaco-list-row:visible")
          .filter({ hasText: "configuration.yaml" })
          .first()
          .click();
        const lines = page.locator(".monaco-editor .view-line:visible");
        await lines.filter({ hasText: "!include routines.yaml" }).click();
        await keyboard.press("End");
        await keyboard.press("ArrowLeft");
        await keyboard.press("F12");
        const alias = lines.filter({ hasText: "alias: Garden light" });
        await alias.click();
        const tab = page
          .locator(".tab.active:visible")
          .filter({ hasText: "routines.yaml" });
        async function save() {
          await tab.and(page.locator(".dirty")).waitFor();
          await keyboard.press("ControlOrMeta+s");
          await tab.and(page.locator(":not(.dirty)")).waitFor();
        }
        await keyboard.press("End");
        await keyboard.press("s");
        await save();
        assert.equal(
          readFileSync(file, "utf8"),
          original.replace("light", "lights"),
        );
        assert.deepEqual(
          diff()
            .split("\n")
            .filter((line) => /^[+-]/.test(line)),
          [
            "--- a/routines.yaml",
            "+++ b/routines.yaml",
            "-- alias: Garden light",
            "+- alias: Garden lights",
          ],
        );
        await keyboard.press("ControlOrMeta+z");
        await save();
        assert.equal(readFileSync(file, "utf8"), original);
        assert.equal(diff(), "");
      },
      undefined,
      folder,
    );
    console.log(
      "Verified Studio YAML save, Git diff and undo on",
      mounted ? "a separate tmpfs mount" : "the local filesystem",
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
