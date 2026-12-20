export async function checkScriptSelector(page) {
  const picker = page.locator(".quick-input-widget");
  await page.keyboard.press("ControlOrMeta+p");
  await picker.locator("input").first().fill("welcome.yaml");
  await picker
    .locator(".monaco-list-row:visible")
    .filter({ hasText: "welcome.yaml" })
    .first()
    .click();

  const lines = page.locator(".monaco-editor .view-line:visible");
  const box = lines.filter({ hasText: "mode: box" });
  const slider = lines.filter({ hasText: "mode: slider" });
  const typo = lines.filter({ hasText: "mde: slider" });
  await box.click();
  await page.keyboard.press("End");
  // Complete at the start of the existing value to test full replacement.
  for (const char of "box") await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Control+Space");
  await page
    .locator(".suggest-widget .monaco-list-row:visible")
    .getByText("slider", { exact: true })
    .first()
    .click();

  async function hover(text) {
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.press("ControlOrMeta+i");
    await page
      .locator(".monaco-hover:visible")
      .filter({ hasText: text })
      .first()
      .waitFor();
    await page.keyboard.press("Escape");
  }
  await slider.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await hover("Choose box or slider");
  await page.keyboard.press("Delete");
  await typo.waitFor();
  await page
    .locator(".monaco-editor .squiggly-warning:visible")
    .first()
    .waitFor();
  await hover("script.selector");
  await page.keyboard.press("ControlOrMeta+.");
  await page
    .locator(".action-widget .monaco-list-row:visible")
    .filter({ hasText: "Replace “mde” with “mode”" })
    .click();
  await slider.waitFor();

  for (const line of [typo, slider, box]) {
    await page.keyboard.press("ControlOrMeta+z");
    await line.waitFor();
  }
  await page
    .locator(".tab.active:not(.dirty)")
    .filter({ hasText: "welcome.yaml" })
    .waitFor();
  await page.keyboard.press("ControlOrMeta+w");
  console.log(
    "Completed, inspected and corrected a script field selector offline",
  );
}
