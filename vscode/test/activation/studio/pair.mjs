import { expect } from "playwright/test";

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
  await page.keyboard.press("F1");
  await picker.locator("input").first().fill(">Spook: Open Automation");
  await rows.filter({ hasText: "Open Automation" }).first().click();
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
