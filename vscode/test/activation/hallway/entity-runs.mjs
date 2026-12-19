export async function checkEntityRuns(page) {
  const picker = page.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
  const lines = page.locator(".monaco-editor .view-line:visible");
  async function command(name) {
    await page.keyboard.press("F1");
    await picker
      .locator("input")
      .first()
      .fill(">" + name);
    await rows
      .filter({ hasText: name.split(": ")[1] })
      .first()
      .click();
  }

  // Put the caret inside the explicit target, even when YAML tokenization
  // splits the entity ID across several spans.
  const target = lines.filter({ hasText: "light.hallway" }).first();
  await target.click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await command("Spook: Find Recorded Runs for Entity");

  // At 30 lx the condition blocked the action. The latest actual target is
  // the earlier 12 lx run after saving the change from 100% to 10%.
  const hallway = rows.filter({ hasText: "automation.hallway_lighting" });
  await hallway
    .first()
    .filter({ hasText: "Target in YAML only" })
    .filter({ hasText: "Conditions not met" })
    .waitFor();
  await hallway
    .filter({ hasText: "Action targeted entity" })
    .filter({ hasText: "Finished" })
    .first()
    .click();

  const recorded = page
    .locator(".statusbar-item:visible")
    .filter({ hasText: /Finished.*\d+\/\d+.*Action reached/ })
    .filter({ hasNotText: "No source" });
  await recorded.waitFor();
  await lines
    .filter({ hasText: /brightness_pct:.*\b10\s+if\b/ })
    .first()
    .waitFor();
  await command("View: Close Editor");
  await recorded.waitFor({ state: "hidden" });
  await target.waitFor();
  console.log(
    "Opened the recorded hallway light action and distinguished the blocked run",
  );
}
