import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function installNested(repository) {
  const folder = join(repository, "smart", "house");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(repository, "compose.yaml"), "services: {}\n");
  writeFileSync(
    join(folder, "configuration.yaml"),
    "automation: !include routines.yaml\n",
  );
  writeFileSync(
    join(folder, "routines.yaml"),
    "- alias: Nested example\n  triggers: []\n  actions: []\n",
  );
}

export async function checkNested(page) {
  const repository = page.url();
  const picker = page.locator(".quick-input-widget");
  const lines = page.locator(".monaco-editor .view-line:visible");
  async function pick(name, command = false) {
    await page.keyboard.press(command ? "F1" : "ControlOrMeta+p");
    await picker
      .locator("input")
      .first()
      .fill(command ? ">Spook: " + name : name);
    await picker
      .locator(".monaco-list-row:visible")
      .filter({ hasText: name })
      .first()
      .click();
  }
  await pick("configuration.yaml");
  const include = lines.filter({ hasText: "routines.yaml" }).first();
  await include.click();
  await pick("Use Configuration Folder", true);
  await page.getByRole("button", { name: "Open Folder", exact: true }).click();
  await page.getByRole("button", { name: "Keep Offline", exact: true }).click();
  await pick("configuration.yaml");
  await include.click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("F12");
  await lines.filter({ hasText: "Nested example" }).first().waitFor();
  await page.goto(repository);
  await page.locator(".monaco-workbench").waitFor();
  await pick("compose.yaml");
  await lines.filter({ hasText: "services:" }).first().waitFor();
  console.log(
    "Followed a nested include offline and reopened a file in the parent folder",
  );
}
