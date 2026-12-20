import assert from "node:assert/strict";

export async function checkPaste(page) {
  const { keyboard } = page;
  const context = page.context();
  const picker = page.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
  const lines = page.locator(".monaco-editor .view-line:visible");
  const clean = page
    .locator(".tab.active:not(.dirty):visible")
    .filter({ hasText: "browser_smoke.yaml" });
  const original = lines.filter({ hasText: "description: Studio update" });
  await clean.waitFor();
  await original.click();

  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: new URL(page.url()).origin,
  });
  try {
    await keyboard.press("ControlOrMeta+a");
    await keyboard.insertText(
      "alias: Paste test\ntriggers: []\nactions:\n  - action: light.turn_on\n    target:\n      entity_id:",
    );
    const empty = lines.filter({ hasText: /^\s*entity_id:$/ });
    await empty.click();
    await keyboard.press("End");
    await page.evaluate(() =>
      navigator.clipboard.writeText(
        "light.hallway\nlight.porch\nlight.hallway",
      ),
    );
    await keyboard.press("F1");
    await picker.locator("input").first().fill(">Paste As");
    await rows
      .locator(".label-name")
      .filter({ hasText: /^Paste As(?:\.\.\.|…)$/ })
      .first()
      .click();
    await rows.filter({ hasText: "Spook: Paste Entity IDs" }).click();

    // Plain paste cannot produce indented list markers or remove duplicates.
    const ids = lines.filter({ hasText: /light\.(hallway|porch)/ });
    await ids.nth(1).waitFor();
    assert.deepEqual(
      (await ids.allTextContents()).map((line) =>
        line.replaceAll("\u00a0", " "),
      ),
      ["        - light.hallway", "        - light.porch"],
    );
    await keyboard.press("ControlOrMeta+z");
    await ids.first().waitFor({ state: "hidden" });
    await empty.waitFor();
    await lines.filter({ hasText: "alias: Paste test" }).waitFor();
    await keyboard.press("ControlOrMeta+z");
    await original.waitFor();
    await clean.waitFor();
    console.log(
      "Pasted entity IDs into a managed target and undid both edits without saving",
    );
  } finally {
    try {
      await page.evaluate(() => navigator.clipboard.writeText(""));
    } finally {
      await context.clearPermissions();
    }
  }
}
