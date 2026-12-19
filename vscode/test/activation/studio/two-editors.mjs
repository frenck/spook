import assert from "node:assert/strict";
import { openHomeEditor } from "../home-editor.mjs";
import { changeHomeDescription } from "../home-description.mjs";

export async function checkEditors(page, home) {
  const id = "1234567890123";
  const editor = await openHomeEditor(page.context().browser(), home, id);
  try {
    const lines = page.locator(".monaco-editor .view-line:visible");
    const line = (hasText) => lines.filter({ hasText }).first();
    const status = (hasText) =>
      page.locator(".statusbar-item").filter({ hasText }).first();
    const picker = page.locator(".quick-input-widget");
    async function command(name) {
      await page.keyboard.press("F1");
      await picker
        .locator("input")
        .first()
        .fill(">Spook: " + name);
      await picker
        .locator(".monaco-list-row:visible")
        .filter({ hasText: name })
        .first()
        .click();
    }
    await command("Open Automation");
    await picker
      .locator(".monaco-list-row:visible")
      .filter({ hasText: "Browser smoke" })
      .first()
      .click();
    const original = await home.read("Automation");
    await line(original).click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(" local edit");
    const local = line(original + " local edit");
    await local.waitFor();
    await status("Local draft").waitFor();
    assert.equal(await home.read("Automation"), original);

    const remote = "From Home Assistant";
    await changeHomeDescription(editor, id, remote);
    await status("Changed in Home Assistant").waitFor();
    await local.click();
    await page.keyboard.press("ControlOrMeta+s");
    await page
      .getByRole("button", { name: "Compare with Saved", exact: true })
      .waitFor();
    await local.waitFor();
    assert.equal(await home.read("Automation"), remote);

    await command("Reload from Home Assistant");
    await page.getByRole("button", { name: "Reload", exact: true }).click();
    await line(remote).waitFor();
    await status("Changed in Home Assistant").waitFor({ state: "hidden" });
    console.log("Kept both editors' changes separate until explicit reload");
  } finally {
    await editor.context().close();
  }
}
