import assert from "node:assert/strict";

import { expect } from "playwright/test";

import { runCommand } from "../palette.mjs";

function controls(page) {
  const picker = page.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
  async function command(name) {
    await runCommand(page, name);
  }
  const tab = page.locator(".tab").filter({ hasText: "browser_smoke.yaml" });
  const description = page
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: /^description:/ });
  async function localDraft() {
    await command("Spook: Open Local Draft…");
    const saved = rows
      .filter({ hasText: "browser_smoke" })
      .filter({ hasText: "Kept as a draft" });
    await saved.waitFor();
    return saved;
  }
  return { tab, description, command, localDraft };
}

export async function stageRollbackDraft(page, home) {
  // checkDraftPair left this automation dirty after validating it.
  const original = await home.read("Automation");
  const edited = original + " pending validation";
  const { tab, description, command, localDraft } = controls(page);
  await tab.click();
  await tab.and(page.locator(".active.dirty")).waitFor();
  await expect(description).toHaveText("description: " + edited);
  // Invoke VS Code's file command explicitly. Spook's save shortcut publishes.
  await command("File: Save All Files");
  await tab.and(page.locator(".active:not(.dirty)")).waitFor();
  await command("View: Close Editor");
  await tab.waitFor({ state: "hidden" });
  await localDraft();
  await page.keyboard.press("Escape");
  assert.equal(await home.read("Automation"), original);

  return async function checkRollback(page) {
    const { tab, description, localDraft } = controls(page);
    await (await localDraft()).click();
    await tab.and(page.locator(".active:not(.dirty)")).waitFor();
    await expect(description).toHaveText("description: " + edited);
    assert.equal(await home.read("Automation"), original);
  };
}
