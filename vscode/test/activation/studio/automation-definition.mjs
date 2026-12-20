import { writeFileSync } from "node:fs";
import { join } from "node:path";

const caller = "automation_caller.yaml";
const destination = "automation_destination.yaml";

export function installAutomationDefinition(project) {
  writeFileSync(
    join(project, "scripts", caller),
    `sequence:
  - action: automation.trigger
    target:
      entity_id: automation.browser_smoke
`,
  );
  // Only the ID matches the automation registered by the disposable home.
  writeFileSync(
    join(project, "packages", destination),
    `automation:
  - id: "1234567890123"
    alias: Local browser destination
    triggers: []
    actions: []
`,
  );
}

export async function checkAutomationDefinition(page) {
  const picker = page.locator(".quick-input-widget");
  const lines = page.locator(".monaco-editor .view-line:visible");
  const tab = (name) =>
    page.locator(".tab.active:not(.dirty)").filter({ hasText: name });

  await page.keyboard.press("ControlOrMeta+p");
  await picker.locator("input").first().fill(caller);
  await picker
    .locator(".monaco-list-row:visible")
    .filter({ hasText: caller })
    .first()
    .click();
  await tab(caller).waitFor();
  await lines
    .filter({ hasText: "entity_id: automation.browser_smoke" })
    .click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("F12");
  await tab(destination).waitFor();
  await lines.filter({ hasText: "Local browser destination" }).waitFor();
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: /Ln 2, Col 9\b/ })
    .first()
    .waitFor();
  await page.keyboard.press("ControlOrMeta+w");
  await tab(destination).waitFor({ state: "hidden" });
  if (await tab(caller).isVisible())
    await page.keyboard.press("ControlOrMeta+w");
  console.log("Followed an automation entity to its linked YAML package by ID");
}
