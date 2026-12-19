import { readFileSync, writeFileSync } from "node:fs";

// A failed check logs the server's reported line. Keep the local copy valid.
export async function checkDiagnostics(page, serverConfig) {
  const saved = readFileSync(serverConfig, "utf8");
  try {
    writeFileSync(
      serverConfig,
      saved.replace("name: Test Home", "name: Test Home\n  bogus: true"),
    );
    const picker = page.locator(".quick-input-widget");
    const command = "Check Home Assistant Configuration";
    await page.keyboard.press("F1");
    await picker
      .locator("input")
      .first()
      .fill(">Spook: " + command);
    await picker
      .locator(".monaco-list-row:visible")
      .filter({ hasText: command })
      .first()
      .click();
    await page
      .getByRole("button", { name: "Show Repairs and Logs", exact: true })
      .click();
    const rows = page.locator(".monaco-list-row:visible");
    const group = rows.filter({ hasText: /^Recent logs/ }).first();
    await group.waitFor();
    if ((await group.getAttribute("aria-expanded")) !== "true")
      await group.locator(".monaco-tl-twistie").click();
    const log = rows
      .filter({ hasText: "The system cannot check_config" })
      .first();
    await log.click({ button: "right" });
    await page
      .locator(".monaco-menu:visible")
      .getByText("Open Reported YAML", { exact: true })
      .first()
      .hover();
    await page.keyboard.press("Enter");
    await page
      .locator(".tab.active")
      .filter({ hasText: "configuration.yaml" })
      .first()
      .waitFor();
    await page
      .locator(".statusbar-item")
      .filter({ hasText: /Ln 3, Col 1\b/ })
      .first()
      .waitFor();
    console.log(
      "Followed a failed server check to linked configuration.yaml line 3",
    );
  } finally {
    writeFileSync(serverConfig, saved);
  }
}
