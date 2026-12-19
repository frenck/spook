import assert from "node:assert/strict";

// The caller owns page.context() so it can keep this editor open alongside VS Code.
export async function openHomeEditor(browser, home, id) {
  assert.match(home.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const editor = home.url + "/config/automation/edit/" + encodeURIComponent(id);
  const context = await browser.newContext({ locale: "en-US" });
  try {
    const page = await context.newPage();
    await page.goto(editor);
    await page.waitForURL(home.url + "/auth/authorize**");
    const password = page.locator("input[type=password]");
    await password.fill(home.password);
    await page.locator("input[type=text]").first().fill(home.username);
    await password.press("Enter");
    await page.waitForURL((url) => url.origin + url.pathname === editor);
    await page.locator("ha-automation-editor").waitFor();
    // Confirm the disposable server’s initial loopback HTTP configuration.
    await page
      .locator("dialog-http-pending-config ha-button")
      .filter({ hasText: "Confirm" })
      .click();
    return page;
  } catch (error) {
    await context.close();
    throw error;
  }
}
