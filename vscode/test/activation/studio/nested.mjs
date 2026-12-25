import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { openFile, runCommand } from "../palette.mjs";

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
  const lines = page.locator(".monaco-editor .view-line:visible");
  async function pick(name) {
    await openFile(page, name);
  }
  await pick("configuration.yaml");
  const include = lines.filter({ hasText: "routines.yaml" }).first();
  await include.click();
  await runCommand(page, "Spook: Use Configuration Folder");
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
