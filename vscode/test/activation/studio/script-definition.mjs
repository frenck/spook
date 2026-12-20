import { appendFileSync } from "node:fs";
import { join } from "node:path";

export function installFileScript(config) {
  // The key is also declared in the linked project's packages/porch.yaml.
  appendFileSync(
    join(config, "configuration.yaml"),
    `
script porch:
  porch_wait:
    alias: Outdoor pause
    sequence:
      - delay: 1
`,
  );
}

export async function checkFileScript(page) {
  const picker = page.locator(".quick-input-widget");
  const input = picker.locator("input").first();
  const rows = picker.locator(".monaco-list-row:visible");
  await page.keyboard.press("F1");
  await input.fill(">Spook: Find Entity");
  await rows.filter({ hasText: "Find Entity…" }).first().click();
  await picker.getByText("Find entity · Test Home", { exact: true }).waitFor();
  await input.fill("script.porch_wait");
  const row = rows.filter({ hasText: "script.porch_wait" }).first();
  await row.hover();
  await row.locator(".codicon-go-to-file").click();
  await page
    .locator(".tab.active:not(.dirty)")
    .filter({ hasText: "porch.yaml" })
    .waitFor();
  await page
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: "porch_wait:" })
    .waitFor();
  await page.keyboard.press("ControlOrMeta+w");
  console.log(
    "Opened the file-owned script from Find Entity at its linked package key",
  );
}
