function commands(page, workbench = page) {
  const picker = workbench.locator(".quick-input-widget");
  const input = picker.locator("input").first();
  const rows = picker.locator(".monaco-list-row:visible");

  async function browse(name, title) {
    await page.keyboard.press("F1");
    await input.fill(">Spook: " + name);
    await rows.filter({ hasText: name }).first().waitFor();
    await page.keyboard.press("Enter");
    await picker.filter({ hasText: title }).waitFor();
  }

  return { picker, input, rows, browse };
}

export async function checkStudioSignIn(page, workbench = page) {
  const { picker, input, rows, browse: command } = commands(page, workbench);
  // Cancel before choosing a sign-in method. The following browse checks
  // must still use the original Supervisor connection.
  await command("Connect to Home Assistant", "Enter Home Assistant URL");
  await input.fill("https://example.invalid/");
  await rows.first().filter({ hasText: "Enter Home Assistant URL" }).waitFor();
  await page.keyboard.press("Enter");
  const warning = workbench
    .locator(".monaco-dialog-box:visible")
    .filter({ hasText: "Studio Code Server cannot receive" });
  await warning.getByRole("button", { name: /Paste Access Token/ }).waitFor();
  await warning.getByRole("button", { name: /Open Security Page/ }).waitFor();
  await page.keyboard.press("Escape");
  await warning.waitFor({ state: "hidden" });
  await picker.waitFor({ state: "hidden" });
}

export async function checkBrowse(page) {
  const { picker, input, rows, browse } = commands(page);
  await checkStudioSignIn(page);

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

  // Connection Details requests get_config before taking its activity snapshot.
  await browse("Connection Details", "Test Home · Connection Details");
  await input.fill("Home data");
  await picker
    .getByRole("option", {
      name: /Home data.*\b[1-9]\d* requests? · median \d+ ms · p95 \d+ ms · \d+ failed · \d+ timed out/,
    })
    .waitFor();
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "hidden" });
  console.log(
    "Found Home data request latency by keyboard in Connection Details",
  );
}
