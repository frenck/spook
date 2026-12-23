import assert from "node:assert/strict";
import { expect } from "playwright/test";
import { openHomeEditor } from "../home-editor.mjs";
import { changeHomeDescription } from "../home-description.mjs";
import { runCommand } from "../palette.mjs";

export async function checkEditors(page, home) {
  const id = "1234567890123";
  const editor = await openHomeEditor(page.context().browser(), home, id);
  try {
    const lines = page.locator(".monaco-editor .view-line:visible");
    const line = (hasText) => lines.filter({ hasText }).first();
    const status = (hasText) =>
      page.locator(".statusbar-item").filter({ hasText }).first();
    const picker = page.locator(".quick-input-widget");
    async function command(name, prefix = "Spook: ") {
      await runCommand(page, prefix + name);
    }
    await command("Open Automation");
    await picker
      .locator(".monaco-list-row:visible")
      .filter({ hasText: "Browser smoke" })
      .first()
      .click();
    const initial = await home.read("Automation");
    await line(initial).click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(" from Studio");
    const original = initial + " from Studio";
    await line(original).waitFor();
    await status("Save to Test Home").waitFor();
    assert.equal(await home.read("Automation"), initial);
    await editor.locator("manual-automation-editor").waitFor();
    await page.keyboard.press("ControlOrMeta+s");
    await expect
      .poll(() => home.read("Automation"), { timeout: 15000 })
      .toBe(original);
    await status("Save to Test Home").waitFor({ state: "hidden" });

    await command("Review Previous Revision");
    const diff = page
      .locator(".tab.active")
      .filter({ hasText: "Saved ↔ Previous" });
    await diff.waitFor();
    // The saved description begins with the entire previous description.
    const descriptions = page
      .locator(".monaco-diff-editor .view-line:visible")
      .filter({ hasText: /^description:/ });
    // Monaco can repeat a changed line in an inline diff or sticky header.
    await expect
      .poll(async () => {
        const rows = await descriptions.allTextContents();
        return [
          ...new Set(rows.map((text) => text.replace(/\s+/g, " ").trim())),
        ].sort();
      })
      .toEqual(["description: " + initial, "description: " + original].sort());
    const restore = page.getByRole("button", {
      name: "Restore Locally",
      exact: true,
    });
    await restore.waitFor();
    await command("Clear All Notifications", "Notifications: ");
    await restore.waitFor({ state: "hidden" });
    await command("Close Editor", "View: ");
    await diff.waitFor({ state: "hidden" });
    await expect(line(/^description:/)).toHaveText("description: " + original);
    await status("Save to Test Home").waitFor({ state: "hidden" });
    assert.equal(await home.read("Automation"), original);
    console.log(
      "Dismissed the previous revision after a successful save without restoring it",
    );

    await command("Review Previous Revision");
    await diff.waitFor();
    await restore.click();
    await status("Save to Test Home").waitFor();
    await expect(line(/^description:/)).toHaveText("description: " + initial);
    assert.equal(await home.read("Automation"), original);
    await command("Reload from Home Assistant");
    await page.getByRole("button", { name: "Reload", exact: true }).click();
    await status("Save to Test Home").waitFor({ state: "hidden" });
    await line(original).waitFor();
    assert.equal(await home.read("Automation"), original);
    console.log(
      "Restored the previous revision locally and discarded it without publishing",
    );

    // Read the saved description in Home Assistant's own editor, then
    // change it there while Studio holds a second, unsaved edit.
    await editor.reload();
    await line(original).click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(" local edit");
    const local = line(original + " local edit");
    await local.waitFor();
    await status("Save to Test Home").waitFor();
    assert.equal(await home.read("Automation"), original);

    const remote = "From Home Assistant";
    await changeHomeDescription(editor, id, original, remote);
    await status("Changed in Home Assistant").waitFor();
    await editor.locator("manual-automation-editor").waitFor();
    await local.click();
    await page.keyboard.press("ControlOrMeta+s");
    // The editor toolbar has a button with the same name. Only the one in the
    // notification means the save has ended.
    await page
      .locator(".notification-list-item")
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
