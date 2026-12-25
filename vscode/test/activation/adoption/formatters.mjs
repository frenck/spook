import assert from "node:assert/strict";

import { openFile, runCommand } from "../palette.mjs";

// Both fixtures use ordinary YAML. Prettier is the workspace default.
export async function checkFormatters(page) {
  const line = (hasText) =>
    page
      .locator(".monaco-editor .view-line:visible")
      .filter({ hasText })
      .first();

  async function format(file, before, command, after) {
    await openFile(page, file);
    await line(before).click();

    await runCommand(page, command);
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
