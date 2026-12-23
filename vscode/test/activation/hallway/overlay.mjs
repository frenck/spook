import { checkCondition } from "./hallway-marks.mjs";
import { runCommand } from "../palette.mjs";

// The current draft and the finished run have the same YAML. The light
// level changed from 12 to 30 lx, so their condition decisions must differ.
export async function checkOverlay(page) {
  const picker = page.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
  async function command(name) {
    await runCommand(page, name);
  }
  const conditions = page
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: "numeric_state" });
  await command("View: Split Editor Right");
  await conditions.nth(1).click();
  await command("Spook: Show Recorded Runs (Traces)");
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
    .filter({ hasText: /Value\s+12(?!\d)/ })
    .first()
    .waitFor();
  await page.keyboard.press("Escape");
  await command("View: Close Editor Group");
  await recorded.waitFor({ state: "hidden" });
  await conditions.nth(1).waitFor({ state: "hidden" });
  await checkCondition(page, false);
  console.log("Kept the recorded pass separate from the live hallway failure");
}
