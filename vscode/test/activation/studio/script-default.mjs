export async function checkScriptDefault(page) {
  const picker = page.locator(".quick-input-widget");
  await page.keyboard.press("ControlOrMeta+p");
  await picker.locator("input").first().fill("scripts/example.yaml");
  await picker
    .locator(".monaco-list-row:visible")
    .filter({ hasText: "example.yaml" })
    .first()
    .click();

  const tab = page.locator(".tab.active").filter({ hasText: "example.yaml" });
  await tab.waitFor();
  const lines = page.locator(".monaco-editor .view-line:visible");
  const original = lines.filter({ hasText: /^\s*default:\s*'light\.hal'\s*$/ });
  await original.click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Control+Space");
  await page
    .locator(".suggest-widget .monaco-list-row:visible")
    .filter({ hasText: "light.hallway" })
    .first()
    .dblclick();
  await lines
    .filter({ hasText: /^\s*default:\s*'light\.hallway'\s*$/ })
    .waitFor();

  await page.keyboard.press("ControlOrMeta+z");
  await original.waitFor();
  await page
    .locator(".tab.active:not(.dirty)")
    .filter({ hasText: "example.yaml" })
    .waitFor();
  await page.keyboard.press("ControlOrMeta+w");
  await tab.waitFor({ state: "hidden" });
  console.log(
    "Completed a quoted script default with a linked entity and undid the edit",
  );
}
