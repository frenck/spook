export async function checkScriptReferences(page) {
  const picker = page.locator(".quick-input-widget");
  const input = picker.locator("input").first();
  const choices = picker.locator(".monaco-list-row:visible");
  await page.keyboard.press("ControlOrMeta+p");
  await input.fill("welcome.yaml");
  await choices.filter({ hasText: "welcome.yaml" }).first().click();

  const tab = page
    .locator(".tab.active:not(.dirty)")
    .filter({ hasText: "welcome.yaml" });
  await tab.waitFor();
  await page
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: /^\s*room:\s*$/ })
    .click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("F1");
  await input.fill(">Peek References");
  await choices.filter({ hasText: "Peek References" }).first().click();

  const peek = page.locator(".peekview-widget:visible");
  const rows = peek.locator(".monaco-list-row:visible");
  // A single result file can appear only in the peek header.
  await peek.filter({ hasText: "arrival.yaml" }).waitFor();
  const caller = rows.filter({ hasText: "arrival.yaml" }).first();
  if (
    (await caller.isVisible()) &&
    (await caller.getAttribute("aria-expanded")) === "false"
  )
    await caller.locator(".monaco-tl-twistie").click();
  await rows
    .filter({ hasText: /room:\s*kitchen/ })
    .first()
    .waitFor();
  await page.keyboard.press("Escape");
  await peek.waitFor({ state: "hidden" });
  await tab.waitFor();
  await page.keyboard.press("ControlOrMeta+w");
  console.log("Found the offline script caller from its input declaration");
}
