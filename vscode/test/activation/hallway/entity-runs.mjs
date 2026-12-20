import assert from "node:assert/strict";
import { parse } from "yaml";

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
  await command("Spook: Make Scenario Draft…");
  await rows.filter({ hasText: "light.turn_on" }).first().click();
  const draft = page.locator('.monaco-editor[data-uri^="untitled:"]:visible');
  await draft
    .locator(".view-line")
    .filter({ hasText: "action: light.turn_on" })
    .click();
  await page.keyboard.press("ControlOrMeta+a");
  // Read the full buffer, including off-screen lines, without touching the
  // system clipboard. Only the chosen identifiers belong in the scenario.
  const text = await page.evaluate(() => {
    const clipboardData = new DataTransfer();
    document.activeElement.dispatchEvent(
      new ClipboardEvent("copy", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
    return clipboardData.getData("text/plain");
  });
  assert.doesNotMatch(
    text,
    /brightness|\{\{|sleep_mode|hallway_motion|hallway_lux|light\.hallway|run_id|context_id/,
  );
  assert.deepEqual(parse(text), {
    name: "Check automation.hallway_lighting",
    automation: "automation.hallway_lighting",
    given: {},
    when: { trigger: "0" },
    then: [{ action: "light.turn_on" }],
  });
  await command("View: Close Editor");
  await page
    .locator(".monaco-dialog-box:visible")
    .getByRole("button", { name: "Don't Save", exact: true })
    .click();
  await draft.waitFor({ state: "hidden" });
  await recorded.waitFor();
  console.log(
    "Discarded an untitled hallway scenario containing only identifiers",
  );
  await command("View: Close Editor");
  await recorded.waitFor({ state: "hidden" });
  await target.waitFor();
  console.log(
    "Opened the recorded hallway light action and distinguished the blocked run",
  );
}

// Use a separate script on the disposable home. Its two calls share the
// same action path, so only the recorded timestamp distinguishes them.
export async function checkRepeatVisits(page, home) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(home.url))
    throw new Error("Expected a disposable home");
  const reply = await fetch(home.url + "/api/services/script/visit_example", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + home.token,
      "Content-Type": "application/json",
    },
    body: "{}",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!reply.ok)
    throw new Error("Failed to record repeat script: " + reply.status);
  const picker = page.locator(".quick-input-widget");
  const input = picker.locator("input").first();
  const rows = picker.locator(".monaco-list-row:visible");
  const step = page
    .locator(".statusbar-item:visible")
    .filter({ hasText: /Finished.*\d+\/\d+.*Action reached/ });
  let previous;
  for (const visit of [1, 2]) {
    await page.keyboard.press("F1");
    await input.fill(">Spook: Find Recorded Runs for Entity");
    await rows
      .filter({ hasText: "Find Recorded Runs for Entity" })
      .first()
      .click();
    await rows.filter({ hasText: "input_boolean.sleep_mode" }).first().click();
    await rows
      .filter({ hasText: "script.visit_example" })
      .filter({ hasText: "2 visits" })
      .first()
      .click();
    await rows
      .filter({ hasText: "Visit " + visit })
      .filter({ hasText: "sequence/0/repeat/sequence/0" })
      .first()
      .click();
    await step.waitFor();
    const current = await step.innerText();
    if (current === previous)
      throw new Error("Both repeat visits opened the same step");
    previous = current;
    await page.keyboard.press("F1");
    await input.fill(">View: Close Editor");
    await rows.filter({ hasText: "Close Editor" }).first().click();
    await step.waitFor({ state: "hidden" });
  }
  console.log("Opened distinct recorded visits to the same repeated action");
}
