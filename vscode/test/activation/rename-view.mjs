import assert from "node:assert/strict";

// F2 should only edit the view and links after a cross-file review.
export async function renameView(page, before, after, linked, approve) {
  const lines = page.locator(".monaco-editor .view-line:visible");
  const line = lines.filter({ hasText: "path: " + before }).first();
  await line.click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("F2");
  const field = page.locator(".rename-box input:visible").first();
  await field.waitFor();
  assert.equal(await field.inputValue(), before);
  await field.fill(after);
  await field.press("Enter");
  const dialog = page
    .locator(".monaco-dialog-box:visible")
    .filter({ hasText: linked });
  await dialog
    .getByRole("button", {
      name: approve ? "Rename and Update Links" : "Cancel",
      exact: true,
    })
    .click();
  await dialog.waitFor({ state: "hidden" });
  await lines
    .filter({ hasText: "path: " + (approve ? after : before) })
    .first()
    .waitFor();
}
