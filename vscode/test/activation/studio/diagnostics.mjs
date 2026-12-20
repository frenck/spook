import { menuAction } from "../keyboard.mjs";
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
    // Severity and occurrence count must be announced alongside the message.
    const log = page
      .getByRole("treeitem", {
        name: /^ERROR, The system cannot check_config.*\b\d+ occurrences?\b/,
      })
      .first();
    await log.waitFor();
    const tree = page.getByRole("tree", { name: "Repairs and Logs" });
    await tree.and(page.locator(":focus")).waitFor();
    // Other errors can arrive while the tree opens. Navigate by the
    // announced message instead of assuming the first log is the check.
    const active = log.and(page.locator(".focused"));
    if (!(await active.isVisible())) {
      await page.keyboard.press("Home");
      for (let i = 0; i < 30 && !(await active.isVisible()); i++)
        await page.keyboard.press("ArrowDown");
    }
    await active.waitFor();
    await menuAction(page, "Open Reported YAML");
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
