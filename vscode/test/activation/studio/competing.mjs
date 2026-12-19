import assert from "node:assert/strict";
import { expect } from "playwright/test";

export async function checkCompeting(page, home) {
  const tabs = page.locator(".tab");
  const linked = tabs.filter({ hasText: "automations.yaml" }).first();
  const managed = tabs.filter({ hasText: "browser_smoke.yaml" }).first();
  const lines = page.locator(".monaco-editor .view-line:visible");
  const line = (hasText) => lines.filter({ hasText }).first();
  const marker = "keep this local edit";
  const original = "Studio update";
  const blocked = "Blocked edit";

  async function replace(from, to) {
    await line(from).click();
    await page.keyboard.press("End");
    for (let i = 0; i < from.length; i++)
      await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.insertText(to);
    await line(to).waitFor();
  }

  await page.keyboard.press("ControlOrMeta+p");
  const picker = page.locator(".quick-input-widget");
  await picker.locator("input").first().fill("automations.yaml");
  // Recent entries move while Quick Open filters. Wait for the intended
  // file to lead the results before accepting the keyboard selection.
  await picker
    .locator(".monaco-list-row:visible")
    .first()
    .filter({ hasText: "automations.yaml" })
    .waitFor();
  await page.keyboard.press("Enter");
  await page
    .locator(".tab.active")
    .filter({ hasText: "automations.yaml" })
    .first()
    .waitFor();
  await page.keyboard.press("ControlOrMeta+Home");
  await line("Morning check").click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" # " + marker);
  await line(marker).waitFor();
  await linked.and(page.locator(".dirty")).waitFor();

  await managed.click();
  await page
    .locator(".statusbar-item")
    .filter({ hasText: "Unsaved automations.yaml" })
    .first()
    .waitFor();
  await replace(original, blocked);
  await page.keyboard.press("ControlOrMeta+s");
  const review = page.getByRole("button", { name: "Review File", exact: true });
  await review.waitFor();
  assert.equal(await home.read("Automation"), original);
  await review.click();
  await linked.and(page.locator(".active.dirty")).waitFor();
  await page
    .locator(".statusbar-item")
    .filter({ hasText: "Pending automation edit" })
    .first()
    .waitFor();
  await line(marker).click();
  await page.keyboard.press("F1");
  await picker.locator("input").first().fill(">File: Revert File");
  await picker
    .locator(".monaco-list-row:visible")
    .filter({ hasText: "Revert File" })
    .first()
    .click();
  await linked.and(page.locator(".active:not(.dirty)")).waitFor();
  await line(marker).waitFor({ state: "hidden" });

  // Poll the disposable home itself. A locally staged buffer also looks clean.
  async function save(expected) {
    await line(expected).click();
    await page.keyboard.press("ControlOrMeta+s");
    await expect
      .poll(() => home.read("Automation"), { timeout: 15_000 })
      .toBe(expected);
    await page
      .locator(".statusbar-item")
      .filter({ hasText: "Local draft" })
      .waitFor({ state: "hidden" });
  }

  await managed.click();
  await save(blocked);
  await replace(blocked, original);
  await save(original);
  console.log("Reviewed competing YAML edits and retried the managed save");
}
