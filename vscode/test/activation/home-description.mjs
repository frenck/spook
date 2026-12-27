import assert from "node:assert/strict";

export async function changeHomeDescription(page, id, expected, description) {
  const editor = page.locator("ha-automation-editor");
  const manual = editor.locator("manual-automation-editor");
  await manual.waitFor();
  await editor
    .locator('ha-dropdown[slot="toolbar-icon"] ha-icon-button[slot="trigger"]')
    .click();
  await editor
    .locator(
      'ha-dropdown[slot="toolbar-icon"] ha-dropdown-item[value="rename"]',
    )
    .click();

  const dialog = page.locator("ha-dialog-automation-save");
  const add = dialog.locator("ha-assist-chip#description");
  const field = dialog.locator('ha-textarea[name="description"] textarea');
  await add.or(field).waitFor();
  if (await add.isVisible()) await add.click();
  assert.equal(await field.inputValue(), expected);
  console.log(
    "Verified the Studio save in the Home Assistant automation editor",
  );
  await field.selectText();
  await field.pressSequentially(description);
  await field.press("Tab");
  assert.equal(await field.inputValue(), description);
  await dialog.locator('ha-button[slot="primaryAction"]').click();
  await dialog.waitFor({ state: "hidden" });

  // Rename updates the local editor. Only the floating Save button persists it.
  const url = new URL(
    "/api/config/automation/config/" + encodeURIComponent(id),
    page.url(),
  );
  const [response] = await Promise.all([
    page.waitForResponse(
      (res) => res.url() === url.href && res.request().method() === "POST",
    ),
    manual.locator('ha-button.dirty[slot="fab"]').click(),
  ]);
  assert.ok(
    response.ok(),
    "Home Assistant save failed (" + response.status() + ")",
  );
}
