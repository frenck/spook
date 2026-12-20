import assert from "node:assert/strict";
import { verifyBlueprint } from "./blueprint-home.mjs";

export async function checkBlueprint(page, home) {
  const picker = page.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
  const lines = page.locator(".monaco-editor .view-line:visible");
  const line = (hasText) => lines.filter({ hasText }).first();
  const filled = line("motion_sensor: input_boolean.hallway_motion");
  const snapshot = page
    .locator(".tab.active:visible")
    .filter({ hasText: "Entity snapshot.txt" });
  const inspector = rows
    .filter({ hasText: "Copy entity ID" })
    .filter({ hasText: "input_boolean.hallway_motion" });
  async function command(name, category = "Spook") {
    await page.keyboard.press("F1");
    await picker
      .locator("input")
      .first()
      .fill(">" + category + ": " + name);
    await rows.filter({ hasText: name }).first().click();
  }
  async function choose() {
    await rows.filter({ hasText: "Porch motion" }).first().click();
    await picker.waitFor({ state: "hidden" });
    await line("path: test/porch.yaml").waitFor();
  }
  await command("New Automation from Blueprint");
  await choose();
  await line(/^\s*motion_sensor:\s*$/).waitFor();
  assert.equal(await line("delay:").count(), 0);
  await page.keyboard.press("Control+Space");
  await page
    .locator(".suggest-widget .monaco-list-row:visible")
    .filter({ hasText: /input_boolean\.hallway_motion(?![a-z0-9_])/ })
    .first()
    .click();
  await filled.waitFor();
  await filled.click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("ControlOrMeta+i");
  await page
    .locator(".monaco-hover:visible")
    .filter({ hasText: "input_boolean.hallway_motion" })
    .filter({ hasText: /Hallway\s+motion/ })
    .first()
    .waitFor();
  // Hover can request definitions in the background. It must leave the
  // blueprint in focus until an explicit navigation.
  assert.equal(await picker.isVisible(), false);
  assert.equal(await snapshot.count(), 0);
  assert.ok(await filled.isVisible());
  await page.keyboard.press("Escape");
  await filled.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Shift+ArrowUp");
  await page.keyboard.press("Shift+Home");
  await page.keyboard.insertText("input: {}");
  await line("input: {}").click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Control+Space");
  await page
    .locator(".suggest-widget .monaco-list-row:visible")
    .filter({ hasText: "delay" })
    .first()
    .click();
  await line(/^\s*delay:\s*$/).waitFor();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Shift+Home");
  await page.keyboard.insertText(
    "    motion_sensor: input_boolean.hallway_motion",
  );
  await filled.waitFor();
  await verifyBlueprint(home, false);
  await command("Save to Home Assistant");
  await verifyBlueprint(home, true);
  await filled.click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("F12");
  await snapshot.waitFor();
  await inspector.waitFor();
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "hidden" });
  await line("input_boolean.hallway_motion").waitFor();
  await line("State at lookup").waitFor();
  await command("Close Editor", "View");
  await snapshot.waitFor({ state: "hidden" });
  await filled.click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await command("Find Entity References…");
  const managed = rows.filter({ hasText: "Line " });
  await managed
    .filter({ hasText: "automation.porch_motion" })
    .filter({ hasText: "Blueprint input" })
    .waitFor();
  await managed
    .filter({ hasText: "automation.hallway_lighting" })
    .filter({ hasText: "Trigger" })
    .waitFor();
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "hidden" });
  await line("alias: Porch motion").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("description: Checked defaults");
  await command("Save to Home Assistant");
  await verifyBlueprint(home, true, "Checked defaults");
  await command("Close Editor", "View");
  await filled.waitFor({ state: "hidden" });
  await command("Open Automation");
  await choose();
  await filled.waitFor();
  await line("description: Checked defaults").waitFor();
  await command("Close Editor", "View");
  console.log(
    "Created and reopened Porch motion from a blank blueprint input, preserving the optional default",
  );
}
