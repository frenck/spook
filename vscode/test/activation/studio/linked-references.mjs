// Run after the linked live checks, with the local automation file active.
export async function checkLinkedReferences(page) {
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

  const picker = page.locator(".quick-input-widget");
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
  const managed = rows.filter({ hasText: "script.movie_night.yaml" }).first();
  await local.waitFor();
  await managed.waitFor();

  await page.keyboard.press("ControlOrMeta+Shift+e");
  await managed.waitFor({ state: "hidden" });
  await tab.click();
  await target.waitFor();
  console.log(
    "Found linked and managed light.hallway references from local YAML",
  );
}
