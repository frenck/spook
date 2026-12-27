import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

import { runCommand } from "../palette.mjs";

// The page of a tab is in a frame of its own, and that frame is new each time.
async function tryPage(page) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      if (frame === page.mainFrame()) continue;
      const told = await frame
        .getByText("Nothing was switched.")
        .count()
        .catch(() => 0);
      if (told) return frame;
    }
    await delay(200);
  }
  assert.fail("What Would This Do Now? did not answer");
}

// The hallway is at 30 lx here, and the saved automation wants less than 20.
export async function checkTryNow(page, hallway) {
  hallway.forget();
  await runCommand(page, "Spook: What Would This Do Now?");
  const frame = await tryPage(page);
  const answer = frame.locator("body");
  await answer
    .getByText("This would change nothing, because a condition does not pass.")
    .waitFor();

  await frame.getByRole("textbox", { name: "Hallway illuminance" }).fill("12");
  await frame.getByRole("button", { name: "Ask Again" }).first().click();
  await answer.getByText("and 1 pretended value.").waitFor();
  await answer.getByText("With brightness_pct: 10").waitFor();

  await delay(500);
  assert.deepEqual(hallway.asked(), [], "Asking what it would do switched it");
  await runCommand(page, "View: Close Editor");
  console.log("Told what the hallway would do at 12 lx, and switched nothing");
}

export async function checkRunNow(page, hallway) {
  const question = page.locator(".monaco-dialog-box:visible");
  async function ask() {
    await runCommand(page, "Spook: Run Now");
    await question.getByText("Run Hallway lighting now?").waitFor();
    await question
      .getByText("Its conditions say no right now. Running it here skips them.")
      .waitFor();
  }

  hallway.forget();
  await ask();
  await page.keyboard.press("Escape");
  await question.waitFor({ state: "hidden" });
  await delay(500);
  assert.deepEqual(hallway.asked(), [], "It ran without a yes");

  await ask();
  await question.getByRole("button", { name: "Run Now" }).click();
  const recorded = page
    .locator(".statusbar-item:visible")
    .filter({ hasText: /Finished.*\d+\/\d+/ });
  await recorded.waitFor();
  assert.deepEqual(hallway.asked(), [
    { target: ["light.hallway"], brightness: 10 },
  ]);
  await runCommand(page, "View: Close Editor");
  await recorded.waitFor({ state: "hidden" });
  console.log("Ran the hallway once after a yes, and opened that run");
}
