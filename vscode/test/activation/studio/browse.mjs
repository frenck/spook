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

  // Cancel before choosing a sign-in method. The following browse checks
  // must still use the original Supervisor connection.
  await browse("Connect to Home Assistant", "Enter Home Assistant URL");
  await input.fill("https://example.invalid/");
  await rows.first().filter({ hasText: "Enter Home Assistant URL" }).waitFor();
  await page.keyboard.press("Enter");
  const warning = page
    .locator(".monaco-dialog-box:visible")
    .filter({ hasText: "Studio Code Server cannot receive" });
  await warning.getByRole("button", { name: /Paste Access Token/ }).waitFor();
  await warning.getByRole("button", { name: /Open Security Page/ }).waitFor();
  await page.keyboard.press("Escape");
  await warning.waitFor({ state: "hidden" });
  await picker.waitFor({ state: "hidden" });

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
