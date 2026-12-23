import { readFileSync } from "node:fs";
import { expect } from "playwright/test";
import { runCommand } from "../palette.mjs";

export async function checkPair(
  page,
  home,
  expected,
  updated,
  workbench = page,
) {
  await workbench
    .locator(".statusbar-item:visible")
    .filter({ hasText: "Test Home" })
    .first()
    .waitFor();
  expect(updated).not.toBe(expected);
  expect(await home.read("Automation")).toBe(expected);

  const picker = workbench.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
  await runCommand(page, "Spook: Open Automation", { workbench });
  await rows.filter({ hasText: "Browser smoke" }).first().click();

  const description = workbench
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: /^description:/ });
  await expect(description).toHaveText("description: " + expected);
  await description.click();
  await page.keyboard.press("End");
  for (const char of expected) await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.insertText(updated);
  await expect(description).toHaveText("description: " + updated);
  await page.keyboard.press("ControlOrMeta+s");

  // A clean tab alone could mean the edit was only staged locally.
  await expect
    .poll(() => home.read("Automation"), { timeout: 15_000 })
    .toBe(updated);
}

export async function checkIntegrationRestart(
  page,
  home,
  pairLog,
  previousZip,
  priorVersion,
  currentVersion,
) {
  const saved = await home.read("Automation");
  const description = page
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: /^description:/ });
  await description.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" pending");
  const dirty = page.locator(".tab.active.dirty");
  await dirty.waitFor();
  for (const [zip, version] of [
    ["dist/spook.zip", currentVersion],
    [previousZip, priorVersion],
  ]) {
    await home.restart(zip);
    if (version === priorVersion) {
      // Two rapid restarts can exhaust the bounded automatic retry budget.
      // Exercise the explicit reconnect path after rolling back.
      await runCommand(page, "Spook: Reconnect to Home Assistant");
    }
    await expect
      .poll(
        () =>
          JSON.parse(readFileSync(pairLog, "utf8").trim().split("\n").at(-1))
            .integration,
        { timeout: 60000 },
      )
      .toBe(version);
    await page
      .locator(".statusbar-item:visible")
      .filter({ hasText: "Test Home" })
      .first()
      .waitFor();
    await dirty.waitFor();
    await expect(description).toHaveText("description: " + saved + " pending");
    expect(await home.read("Automation")).toBe(saved);
  }
  await description.click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(description).toHaveText("description: " + saved);
  expect(await home.read("Automation")).toBe(saved);
  console.log(
    "Kept an unsaved automation through integration upgrade and rollback without publishing",
  );
}
