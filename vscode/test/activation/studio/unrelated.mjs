import assert from "node:assert/strict";

export async function checkUnrelated(page) {
  const picker = page.locator(".quick-input-widget");
  async function command(name) {
    await page.keyboard.press("F1");
    await picker
      .locator("input")
      .first()
      .fill(">" + name);
    await picker
      .locator(".monaco-list-row:visible")
      .filter({ hasText: name.split(": ")[1] })
      .first()
      .click();
  }
  // Studio shows the workbench before it has loaded the installed extensions.
  // A command list that is already open never gets their commands.
  const bar = page.locator(".activitybar:visible");
  await bar.locator('[aria-label^="Explorer"]:visible').first().waitFor();
  await bar.locator('[aria-label^="Spook"]:visible').first().waitFor();
  // Wait for the installed extension to respond without starting a connection
  // or explicitly opening the sidebar. Inspect dismissed toasts as well.
  const ready = "No local drafts in this workspace.";
  await command("Spook: Open Local Draft");
  await page.getByText(ready, { exact: true }).first().waitFor();
  // The welcome entry remains available, but must not take over the editor.
  assert.equal(
    await page.locator(".tab").filter({ hasText: "Welcome to Spook" }).count(),
    0,
  );
  assert.equal(
    await page
      .locator(".sidebar:visible .pane-header:visible")
      .filter({ hasText: /^(Spook|Home Assistant|Local Drafts)$/i })
      .count(),
    0,
  );
  await command("Notifications: Show Notifications");
  const center = page.locator(".notifications-center");
  await center.getByText(ready, { exact: true }).first().waitFor();
  assert.equal(
    await center
      .getByText(/Keep Offline|to Home Assistant for live suggestions/)
      .count(),
    0,
  );
  assert.equal(
    await page
      .locator(".statusbar-item:visible")
      .filter({ hasText: /Test Home|Spook: Reconnecting/ })
      .count(),
    0,
  );
}
