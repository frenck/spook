import { linkFolder } from "./live.mjs";

export async function openLinkedFolder(page) {
  await page
    .locator(".statusbar-item")
    .filter({ hasText: "Test Home" })
    .first()
    .waitFor();
  await linkFolder(page);
}

export async function checkLinkedReferences(page) {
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
  const target = page
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: "extra_light" })
    .first();
  const cursor = page
    .locator(".statusbar-item:visible")
    .filter({ hasText: /Ln 20, Col 28\b/ })
    .first();
  // Quick Open may still be restoring the cursor when the tab appears.
  for (let attempt = 0; ; attempt++) {
    await page.keyboard.press("ControlOrMeta+End");
    await target.click();
    await page.keyboard.press("End");
    for (const _ of 'allway, "{{ extra_light }}"]')
      await page.keyboard.press("ArrowLeft");
    if (
      attempt === 2 ||
      (await cursor.waitFor({ timeout: 750 }).then(
        () => true,
        () => false,
      ))
    )
      break;
  }
  await cursor.waitFor();
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("ControlOrMeta+i");
  await page
    .locator(".monaco-hover:visible")
    .filter({ hasText: "light.hallway" })
    .filter({ hasText: "Inspect attributes" })
    .first()
    .waitFor();
  await page.keyboard.press("Escape");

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
  await lines.filter({ hasText: "mdi:lamp" }).first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("F1");
  await picker.locator("input").first().fill(">Spook: Open Icons in Editor");
  await picker
    .locator(".monaco-list-row.focused:visible")
    .filter({ hasText: "Open Icons in Editor" })
    .click();
  const icons = page
    .frameLocator("iframe.webview:visible")
    .frameLocator("#active-frame");
  await icons
    .getByRole("searchbox", { name: "Search icons" })
    .fill("mdi:lightbulb");
  await icons
    .getByRole("option", { name: "mdi:lightbulb", exact: true })
    .click();
  await icons
    .getByRole("button", { name: "Insert mdi:lightbulb", exact: true })
    .click();
  await lines.filter({ hasText: "mdi:lightbulb" }).first().waitFor();
  await page.keyboard.press("ControlOrMeta+z");
  await lines.filter({ hasText: "mdi:lamp" }).first().waitFor();
  console.log(
    "Inserted an icon into the original linked YAML and undid the edit",
  );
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
