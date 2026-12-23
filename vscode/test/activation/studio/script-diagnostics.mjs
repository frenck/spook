import { reviewFix } from "../review.mjs";
import { openFile, revertFile } from "../palette.mjs";

export async function checkScriptDiagnostics(page) {
  const lines = page.locator(".monaco-editor .view-line:visible");
  async function revert(file, added) {
    await revertFile(page, file);
    await added.waitFor({ state: "hidden" });
    await page.keyboard.press("ControlOrMeta+w");
  }

  await openFile(page, "welcome.yaml");
  await lines.filter({ hasText: "name: Greeting style" }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Shift+Home");
  await page.keyboard.insertText("    required: true");
  const required = lines.filter({ hasText: "required: true" });
  await required.waitFor();
  const dirty = page.locator(".tab.dirty").filter({ hasText: "welcome.yaml" });
  await dirty.waitFor();

  await openFile(page, "arrival.yaml");
  await lines.filter({ hasText: "action: script.welcome" }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page
    .locator(".monaco-editor .squiggly-warning:visible")
    .first()
    .waitFor();
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("ControlOrMeta+i");
  await page
    .locator(".monaco-hover:visible")
    .filter({ hasText: "script.missing_input" })
    .filter({ hasText: "greeting" })
    .first()
    .waitFor();
  await page.keyboard.press("Escape");
  const greeting = lines.filter({ hasText: /^\s*greeting:\s*$/ });
  await reviewFix(page, "Review missing script inputs…", async () => {
    await page
      .locator(".tab.active:not(.dirty)")
      .filter({ hasText: "arrival.yaml" })
      .waitFor();
    await lines.filter({ hasText: "room: kitchen" }).first().waitFor();
  });
  await greeting.first().waitFor();
  await greeting.first().click();
  await page.keyboard.press("ControlOrMeta+z");
  await greeting.waitFor({ state: "hidden" });
  await lines.filter({ hasText: "action: script.welcome" }).first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page
    .locator(".monaco-editor .squiggly-warning:visible")
    .first()
    .waitFor();
  await page.keyboard.press("ControlOrMeta+.");
  await page
    .locator(".action-widget .monaco-list-row:visible")
    .filter({ hasText: "Add script inputs — greeting" })
    .click();
  await greeting.waitFor();
  await lines.filter({ hasText: "room: kitchen" }).waitFor();
  await revert("arrival.yaml", greeting);
  await dirty.click();
  await required.click();
  await revert("welcome.yaml", required);
  console.log(
    "Fixed a missing script input from an unsaved offline declaration",
  );
}
