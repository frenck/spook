import { linkFolder } from "./live.mjs";

export async function checkLinkedReferences(page) {
  await page
    .locator(".statusbar-item")
    .filter({ hasText: "Test Home" })
    .first()
    .waitFor();
  await linkFolder(page);
  const picker = page.locator(".quick-input-widget");
  await page.keyboard.press("ControlOrMeta+p");
  await picker.locator("input").first().fill("automations.yaml");
  await picker
    .locator(".monaco-list-row:visible")
    .filter({ hasText: "automations.yaml" })
    .first()
    .click();
  const tab = page
    .locator(".tab.active:not(.dirty)")
    .filter({ hasText: "automations.yaml" });
  await tab.waitFor();
  await page.keyboard.press("ControlOrMeta+End");
  const target = page
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: "extra_light" })
    .locator("span")
    .filter({ hasText: "light.hallway" })
    .last();
  await target.click();

  async function references(name) {
    await page.keyboard.press("F1");
    await picker
      .locator("input")
      .first()
      .fill(">References: " + name);
    await picker
      .locator(".monaco-list-row:visible")
      .filter({ hasText: name })
      .first()
      .click();
  }
  await references("Find All References");
  const sidebar = page.locator(".sidebar:visible");
  await sidebar
    .getByText(/^References?(?: Search Results)?$/i)
    .first()
    .waitFor();
  const rows = sidebar.locator(".monaco-list-row:visible");
  const local = rows.filter({ hasText: "automations.yaml" }).first();
  const managed = rows.filter({ hasText: "hallway_lighting.yaml" }).first();
  await local.waitFor();
  await managed.waitFor();

  console.log(
    "Found linked and managed light.hallway references from local YAML",
  );
}
