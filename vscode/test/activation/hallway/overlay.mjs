import { checkCondition } from "./hallway-marks.mjs";

// The current draft and the finished run have the same YAML. The light
// level changed from 12 to 30 lx, so their condition decisions must differ.
export async function checkOverlay(page) {
  const picker = page.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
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
  const conditions = page
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: "numeric_state" });
  await command("View: Split Editor Right");
  await conditions.nth(1).click();
  await command("Spook: Show Recorded Runs");
  await rows.filter({ hasText: "Finished" }).first().click();
  const recorded = page
    .locator(".statusbar-item:visible")
    .filter({ hasText: /Finished.*\d+\/\d+/ });
  await recorded.waitFor();

  await checkCondition(page, false);
  const hover = page.locator(".monaco-hover:visible");
  await page
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: "input_number.hallway_lux" })
    .nth(1)
    .getByText("entity_id")
    .first()
    .hover();
  await hover
    .filter({ hasText: "Passed" })
    .filter({ hasText: /Value\s+12\b/ })
    .first()
    .waitFor();
  await page.keyboard.press("Escape");
  await command("View: Close Editor Group");
  await recorded.waitFor({ state: "hidden" });
  await conditions.nth(1).waitFor({ state: "hidden" });
  await checkCondition(page, false);
  console.log("Kept the recorded pass separate from the live hallway failure");
}
