export async function checkBrowse(page) {
  const picker = page.locator(".quick-input-widget");
  const input = picker.locator("input").first();
  const rows = picker.locator(".monaco-list-row:visible");

  async function browse(name, title) {
    await page.keyboard.press("F1");
    await input.fill(">Spook: " + name);
    await rows.filter({ hasText: name }).first().waitFor();
    await page.keyboard.press("Enter");
    await picker.filter({ hasText: title }).waitFor();
  }

  // Prism exists only on this disposable home. Escape keeps the external
  // Integrations page closed.
  await browse("Browse Loaded Integrations…", "Loaded components · Test Home");
  await input.fill("prism");
  await rows
    .filter({ hasText: /Prism\s*prism/ })
    .first()
    .waitFor();
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "hidden" });

  await browse("Browse Installed Blueprints…", "Blueprints · Test Home");
  await input.fill("test/porch.yaml");
  await rows
    .filter({ hasText: "Porch motion" })
    .filter({ hasText: "automation · test/porch.yaml" })
    .waitFor();
  await page.keyboard.press("Enter");
  await rows
    .filter({ hasText: "Motion sensor" })
    .filter({ hasText: "Required · entity" })
    .waitFor();
  await rows
    .filter({ hasText: "Delay" })
    .filter({ hasText: "Optional · number" })
    .waitFor();
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "hidden" });
  console.log("Found Prism and inspected the installed porch blueprint inputs");
}
