import { linkFolder } from "./live.mjs";

export async function checkLinkedReferences(page) {
  await page
    .locator(".statusbar-item")
    .filter({ hasText: "Test Home" })
    .first()
    .waitFor();
  await linkFolder(page);
  await checkCustomization(page);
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
  // Token spans can still cover the whole line before highlighting finishes.
  await page
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: "extra_light" })
    .first()
    .click();
  await page.keyboard.press("Home");
  for (const _ of "entity_id: [light.h")
    await page.keyboard.press("ArrowRight");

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

async function checkCustomization(page) {
  const picker = page.locator(".quick-input-widget");
  await page.keyboard.press("ControlOrMeta+p");
  await picker.locator("input").first().fill("customizations.yaml");
  await picker
    .locator(".monaco-list-row:visible")
    .filter({ hasText: "customizations.yaml" })
    .first()
    .click();
  const lines = page.locator(".monaco-editor .view-line:visible");
  await lines.filter({ hasText: "'light.hal':" }).first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Control+Space");
  await page
    .locator(".suggest-widget .monaco-list-row:visible")
    .filter({ hasText: "light.hallway" })
    .first()
    .dblclick();
  await lines
    .filter({ hasText: "'light.hallway':" })
    .first()
    .locator("span")
    .filter({ hasText: "light.hallway" })
    .last()
    .hover();
  await page
    .locator(".monaco-hover:visible")
    .filter({ hasText: "light.hallway" })
    .filter({ hasText: "Inspect attributes" })
    .first()
    .waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+z");
  await lines.filter({ hasText: "'light.hal':" }).first().waitFor();
  console.log(
    "Completed and inspected a quoted entity customization inside a linked package",
  );
}
