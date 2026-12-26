import assert from "node:assert/strict";

import { runCommand } from "../palette.mjs";
import { workbench } from "./workbench.mjs";

// Try the Hallway without any home: the mark, the recorded run, a fix, and
// where it leads. Everything here goes through the keyboard or a name.
await workbench(
  async () => undefined,
  async ({ page, command, status }) => {
    await page.locator('.activitybar [aria-label^="Spook"]').first().waitFor();

    const editor = page.locator(".editor-instance:visible").first();
    const above = (name) =>
      editor.locator(".codelens-decoration a").filter({ hasText: name });
    // The recorded run has a tab of its own, with a name that starts the same.
    const name = "Practice · Hallway lighting";
    const tab = page.locator(`.tab[data-resource-name="${name}.yaml"]`);
    const run = page.locator(`.tab[data-resource-name^="${name} · Run"]`);

    await command("Try the Hallway");
    await tab.waitFor();
    await status("Practice hallway");
    await above("Open Recorded Run").waitFor();
    assert.equal(await above("Connect your own home").count(), 0);

    // The cursor waits at the condition.
    await runCommand(page, "Show or Focus Hover");
    const hover = page.locator(".monaco-hover:visible");
    await hover
      .getByText("Practice · Condition does not pass")
      .first()
      .waitFor();
    await hover.getByText("Nothing is switched or saved").first().waitFor();
    await page.keyboard.press("Escape");

    await above("Open Recorded Run").click();
    await run.and(page.locator(".active")).waitFor();
    await page
      .locator(".view-line")
      .filter({ hasText: "This is not a real home" })
      .first()
      .waitFor();
    await status("Practice hallway");
    await tab.click();
    await runCommand(page, "View: Focus Active Editor Group");

    // The cursor is still on the condition. Two lines down is the mistake.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+End");
    await page.keyboard.type("below: 20");
    await above(
      "The condition passes at 12 lx. Connect your own home",
    ).waitFor();

    await page.keyboard.press("ControlOrMeta+S");
    await page
      .locator(".notification-list-item")
      .filter({ hasText: "This is practice. Nothing was saved" })
      .waitFor();

    // Closing the tab ends it. The next time starts with the mistake again.
    await runCommand(page, "View: Close Editor");
    await tab.waitFor({ state: "detached" });
    await command("Try the Hallway");
    await page
      .locator(".view-line")
      .filter({ hasText: /above:\s+20/ })
      .first()
      .waitFor();
    assert.equal(await above("Connect your own home").count(), 0);
    console.log("Verified the practice hallway without a home");
  },
);
