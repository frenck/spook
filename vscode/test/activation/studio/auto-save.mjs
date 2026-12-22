import assert from "node:assert/strict";
import { expect } from "playwright/test";

async function automationIds(home) {
  assert.match(home.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const response = await fetch(home.url + "/api/states", {
    headers: { Authorization: "Bearer " + home.token },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  assert.ok(response.ok, "Could not read the disposable home's automations");
  return (await response.json())
    .map((state) => state.entity_id)
    .filter((id) => id.startsWith("automation."))
    .sort();
}

export async function checkAutoSave(page, home) {
  const before = await automationIds(home);
  assert.ok(before.length);
  const picker = page.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
  // The palette lists what is possible when it opens. Right after a reload that
  // can be before VS Code knows which editor is active, so open it again.
  async function command(name, category = "Spook") {
    const row = rows.filter({ hasText: name }).first();
    for (let attempt = 0; attempt < 4; attempt++) {
      await page.keyboard.press("F1");
      await picker
        .locator("input")
        .first()
        .fill(">" + category + ": " + name);
      const found = await row.waitFor({ timeout: 5000 }).then(
        () => true,
        () => false,
      );
      if (found) break;
      await page.keyboard.press("Escape");
    }
    await row.click();
  }
  const status = (text) =>
    page.locator(".statusbar-item:visible").filter({ hasText: text }).first();
  const local = status("Save to create automation");
  // Studio includes the tooltip in the status button's accessible name.
  const checkDestination = async () => {
    await local.waitFor();
    await expect(local).toHaveAccessibleName(
      /Save to Home Assistant to create this automation on Studio Code Server\. Auto Save keeps the draft local\./,
    );
  };
  const alias = "Auto Save local example";
  const edited = page
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: alias });
  const clean = page
    .locator(".tab.active:not(.dirty)")
    .filter({ hasText: "New automation" });
  const saved = rows
    .filter({ hasText: alias })
    .filter({ hasText: "New automation" })
    .filter({ hasText: "Saved locally" });

  await command("New Automation…");
  await checkDestination();
  await page.keyboard.insertText(alias);
  await edited.waitFor();

  // Short Auto Save delays can suppress the tab's dirty dot. Check the
  // document's actual dirty state in the picker before closing the editor.
  for (let attempt = 0; ; attempt++) {
    await command("Open Local Draft…");
    await picker
      .getByText("Local Drafts in This Workspace", { exact: true })
      .waitFor();
    if (await saved.isVisible()) break;
    assert.ok(
      attempt < 5,
      "Auto Save did not stage the new automation locally",
    );
    await page.keyboard.press("Escape");
  }
  await page.keyboard.press("Escape");
  await clean.waitFor();
  await local.waitFor();
  await command("Close Editor", "View");
  await edited.waitFor({ state: "hidden" });
  await page.reload();
  await status("Test Home").waitFor();
  await command("Open Local Draft…");
  await saved.waitFor();
  await page.keyboard.insertText(alias);
  await saved.and(picker.locator(".monaco-list-row.focused")).waitFor();
  await page.keyboard.press("Enter");
  await edited.waitFor();
  await clean.waitFor();
  await checkDestination();
  assert.deepEqual(await automationIds(home), before);
  await command("Revert Local Changes…");
  await page
    .locator(".monaco-dialog-box:visible")
    .filter({ hasText: "Discard this new automation" })
    .getByRole("button", { name: "Discard", exact: true })
    .click();
  await edited.waitFor({ state: "hidden" });
  await local.waitFor({ state: "hidden" });
  assert.deepEqual(await automationIds(home), before);
  console.log(
    "Recovered and discarded an auto-saved automation without publishing it",
  );
}
