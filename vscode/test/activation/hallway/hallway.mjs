import { checkOverlay } from "./overlay.mjs";
import { checkEntityRuns } from "./entity-runs.mjs";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { hallwayHome } from "./hallway-home.mjs";
import {
  checkCondition,
  checkTriggered,
  checkTemplate,
} from "./hallway-marks.mjs";

export async function checkHallway(page, home) {
  await page
    .locator(".statusbar-item")
    .filter({ hasText: "Test Home" })
    .first()
    .waitFor();
  const hallway = await hallwayHome(home);
  const picker = page.locator(".quick-input-widget");
  const input = picker.locator("input").first();
  const rows = picker.locator(".monaco-list-row:visible");
  const lines = page.locator(".monaco-editor .view-line:visible");
  const brightness = lines.filter({ hasText: "brightness_pct:" }).first();

  async function command(name) {
    await page.keyboard.press("F1");
    await input.fill(">Spook: " + name);
    await rows.filter({ hasText: name }).first().click();
  }
  async function open(expected) {
    await command("Open Automation");
    await rows.filter({ hasText: "Hallway lighting" }).first().waitFor();
    await input.fill("hall");
    await rows.filter({ hasText: "Hallway lighting" }).first().click();
    await brightness
      .filter({ hasText: new RegExp(expected + "\\s+if") })
      .waitFor();
    await checkTemplate(page, expected);
  }
  try {
    await open(100);
    await checkCondition(page, true);
    await hallway.stored(100);
    await hallway.motion(12, 100);
    await checkTriggered(page);
    console.log("At 12 lx, motion requested 100% on the simulated light");

    await brightness.click();
    const prefix = (await brightness.innerText()).trimStart().split("100")[0];
    assert.match(prefix, /^brightness_pct:/);
    await page.keyboard.press("Home");
    for (const char of prefix + "10") await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Delete");
    await checkTemplate(page, 10);
    await hallway.stored(100);
    console.log(
      "The editor preview changed to 10 while the saved template still used 100",
    );
    await command("Save to Home Assistant");
    await hallway.stored(10);
    await page
      .locator(".statusbar-item")
      .filter({ hasText: "Local draft" })
      .waitFor({ state: "hidden" });
    // Each observed motion must land in a distinct displayed second.
    await delay(1050);
    await hallway.motion(12, 10);
    await checkTriggered(page);
    console.log("After saving, motion requested 10% at 12 lx");
    await delay(1050);
    await hallway.motion(30, null);
    await checkTriggered(page);
    await checkCondition(page, false);
    await command("Show Live Checks");
    await rows.filter({ hasText: "Condition does not pass" }).first().waitFor();
    await input.fill("does not pass");
    await page.keyboard.press("Enter");
    await picker.waitFor({ state: "hidden" });
    await page.waitForFunction(() => {
      const row = Array.from(
        document.querySelectorAll(".monaco-editor .view-line"),
      ).find(
        (line) =>
          line.offsetWidth && line.textContent.includes("numeric_state"),
      );
      if (!row) return false;
      const { top, bottom } = row.getBoundingClientRect();
      return Array.from(
        row.closest(".monaco-editor").querySelectorAll(".selected-text"),
      ).some((selection) => {
        const rect = selection.getBoundingClientRect();
        return rect.width > 0 && rect.top < bottom && rect.bottom > top;
      });
    });
    console.log("Jumped to the failed numeric condition from Show Live Checks");
    console.log("Motion at 30 lx failed the condition without a light request");
    await page.keyboard.press("F1");
    await input.fill(">View: Close Editor");
    await rows.filter({ hasText: "Close Editor" }).first().click();
    await brightness.waitFor({ state: "hidden" });
    await open(10);
    await checkCondition(page, false);
    await checkOverlay(page);
    await checkEntityRuns(page);
    console.log(
      "Reopened the saved hallway automation with the updated template",
    );
  } finally {
    await hallway.close();
  }
}
