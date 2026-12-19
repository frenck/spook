// Exercise local configuration editing in a fresh, trusted code-server folder.
export async function offline(page) {
  await page.getByRole("button", { name: "Keep Offline", exact: true }).click();

  const picker = page.locator(".quick-input-widget");
  const input = picker.locator("input").first();
  const rows = picker.locator(".monaco-list-row:visible");
  await page.keyboard.press("ControlOrMeta+p");
  await input.fill("configuration.yaml");
  await rows.filter({ hasText: "configuration.yaml" }).first().click();

  // Go to Definition should follow !include without a connected home.
  const lines = page.locator(".monaco-editor .view-line:visible");
  await lines.filter({ hasText: "automations.yaml" }).first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("F12");
  await lines
    .filter({ hasText: /alias:\s{3}Studio\stest/ })
    .first()
    .waitFor();

  // Use Spook explicitly so a default YAML formatter cannot satisfy the test.
  const format = "Spook: Format Home Assistant YAML";
  // The palette snapshots context keys. F12 can finish before the project scan.
  const row = rows.filter({ hasText: "Format Home Assistant YAML" }).first();
  for (let attempt = 0; attempt < 6; attempt++) {
    await page.keyboard.press("F1");
    await input.fill(">" + format);
    if (
      (await row.isVisible()) ||
      (await row.waitFor({ timeout: 750 }).then(
        () => true,
        () => false,
      ))
    )
      break;
    await page.keyboard.press("Escape");
  }
  await row.click();
  await lines
    .filter({ hasText: /alias:\sStudio\stest/ })
    .first()
    .waitFor();

  const tab = (state) =>
    page.locator(".tab.active" + state).filter({ hasText: "automations.yaml" });
  await tab(".dirty").waitFor();
  await page.keyboard.press("ControlOrMeta+s");
  await tab(":not(.dirty)").waitFor();

  // The target dashboard has never been opened. Completion and definition
  // must find its second view through the local dashboard declarations.
  await page.keyboard.press("ControlOrMeta+p");
  await input.fill("entry.yaml");
  await rows.filter({ hasText: "entry.yaml" }).first().click();
  await lines.filter({ hasText: "navigation_path:" }).first().click();
  await page.keyboard.press("End");
  for (let i = 0; i < "tchen".length; i++)
    await page.keyboard.press("ArrowLeft");
  const suggestion = page
    .locator(".suggest-widget .monaco-list-row:visible")
    .filter({ hasText: "/rooms-board/kitchen" })
    .first();
  // Providers are registered once the opened file is recognized.
  for (let attempt = 0; ; attempt++) {
    await page.keyboard.press("Control+Space");
    try {
      await suggestion.waitFor({ timeout: 1000 });
      break;
    } catch (error) {
      if (attempt === 5 || error.name !== "TimeoutError") throw error;
      await page.keyboard.press("Escape");
    }
  }
  await page.keyboard.press("Escape");
  await page.keyboard.press("F12");
  await page.locator(".tab.active").filter({ hasText: "rooms.yaml" }).waitFor();
  await lines.filter({ hasText: "Kitchen lights" }).first().waitFor();
  await page
    .locator(".statusbar-item")
    .filter({ hasText: /Ln 6, Col / })
    .first()
    .waitFor();
  console.log(
    "Verified offline completion and navigation between YAML dashboards",
  );
}
