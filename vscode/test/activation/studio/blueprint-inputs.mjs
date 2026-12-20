import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { installBlueprint } from "../hallway/blueprint-home.mjs";

const instance = "motion-instance.yaml";
const definition = "motion-source.yaml";

export function installBlueprintInputs(project) {
  installBlueprint(project);
  // Keep porch.yaml unique for the mixed workspace checks.
  const folder = join(project, "blueprints/automation/test");
  renameSync(join(folder, "porch.yaml"), join(folder, definition));
  mkdirSync(join(project, "packages"), { recursive: true });
  writeFileSync(
    join(project, "packages", instance),
    `automation:
  - use_blueprint:
      path: test/${definition}
      input:
        delay: 5
`,
  );
}

export async function checkBlueprintInputs(page) {
  const picker = page.locator(".quick-input-widget");
  const lines = page.locator(".monaco-editor .view-line:visible");
  const sensor = lines.filter({ hasText: "motion_sensor:" });
  await page.keyboard.press("ControlOrMeta+p");
  await picker.locator("input").first().fill(instance);
  await picker
    .locator(".monaco-list-row:visible")
    .filter({ hasText: instance })
    .first()
    .click();
  await lines.filter({ hasText: "input:" }).click();
  await page.keyboard.press("End");
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowLeft");
  await page
    .locator(".monaco-editor .squiggly-warning:visible")
    .first()
    .waitFor();
  await page.keyboard.press("ControlOrMeta+.");
  await page
    .locator(".action-widget .monaco-list-row:visible")
    .filter({ hasText: "Insert required blueprint inputs" })
    .click();
  await sensor.waitFor();
  await page.keyboard.press("Escape");
  await lines.filter({ hasText: "delay: 5" }).waitFor();
  await sensor.click();
  await page.keyboard.press("End");
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("F12");
  await page.locator(".tab.active").filter({ hasText: definition }).waitFor();
  await lines.filter({ hasText: "name: Motion sensor" }).waitFor();
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: /Ln 5, Col 5\b/ })
    .first()
    .waitFor();
  await page.keyboard.press("ControlOrMeta+w");
  await page
    .locator(".tab.active.dirty")
    .filter({ hasText: instance })
    .waitFor();
  await sensor.click();
  await page.keyboard.press("ControlOrMeta+z");
  await sensor.waitFor({ state: "hidden" });
  await page
    .locator(".tab.active:not(.dirty)")
    .filter({ hasText: instance })
    .waitFor();
  await page.keyboard.press("ControlOrMeta+w");
  console.log(
    "Inserted a required blueprint input and followed it to its local declaration offline",
  );
}
