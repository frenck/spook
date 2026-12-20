import assert from "node:assert/strict";

// Both fixtures use ordinary YAML. Prettier is the workspace default.
export async function checkFormatters(page) {
  const picker = page.locator(".quick-input-widget");
  const input = picker.locator("input").first();
  const rows = picker.locator(".monaco-list-row:visible");
  const line = (hasText) =>
    page
      .locator(".monaco-editor .view-line:visible")
      .filter({ hasText })
      .first();

  async function format(file, before, command, after) {
    await page.keyboard.press("ControlOrMeta+p");
    await input.fill(file);
    await rows.filter({ hasText: file }).first().click();
    await line(before).click();

    // The palette snapshots available commands before project discovery ends.
    for (let attempt = 0; ; attempt++) {
      await page.keyboard.press("F1");
      await input.fill(">" + command);
      const option = rows.getByText(command, { exact: true }).first();
      try {
        await option.waitFor({ timeout: 1000 });
        await option.click();
        break;
      } catch (error) {
        if (attempt === 5 || error.name !== "TimeoutError") throw error;
        await page.keyboard.press("Escape");
      }
    }
    await line(after).waitFor();
    await page.locator(".tab.active.dirty").filter({ hasText: file }).waitFor();
    await page.keyboard.press("ControlOrMeta+s");
    await page
      .locator(".tab.active:not(.dirty)")
      .filter({ hasText: file })
      .waitFor();
    await line(after).waitFor();
  }

  await format(
    "compose.yaml",
    /^services:\s\{demo:\s\{image:\salpine\}\}$/,
    "Format Document",
    /^services:\s\{\sdemo:\s\{\simage:\salpine\s\}\s\}$/,
  );
  // A working default formatter alone doesn't prove that Spook recognised
  // this file as unrelated. Check the editor commands after saving too.
  await line("services:").click({ button: "right" });
  const menu = page.locator(".monaco-menu:visible");
  await menu.getByText("Paste", { exact: true }).first().waitFor();
  for (const command of ["Copy YAML Path", "Format Home Assistant YAML"])
    assert.equal(
      await menu.getByText(command, { exact: true }).count(),
      0,
      command,
    );
  await page.keyboard.press("Escape");
  await format(
    "configuration.yaml",
    /^automation:\s{3}!include\sautomations\.yaml$/,
    "Spook: Format Home Assistant YAML",
    /^automation:\s!include\sautomations\.yaml$/,
  );
}
