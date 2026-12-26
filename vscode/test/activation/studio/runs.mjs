import { runCommand } from "../palette.mjs";

// The disposable script checks two false conditions and sets a variable. Seed
// a recording outside the editor so browsing never has to execute a script.
export async function checkRuns(page, home) {
  const response = await fetch(
    home.url + "/api/services/script/trace_example",
    {
      method: "POST",
      headers: {
        Authorization: "Bearer " + home.token,
        "Content-Type": "application/json",
      },
      body: "{}",
    },
  );
  if (!response.ok)
    throw new Error(
      "Could not seed the script trace (" + response.status + ")",
    );
  const picker = page.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
  async function command(name) {
    await runCommand(page, "Spook: " + name);
  }
  await command("Open Script");
  await rows.filter({ hasText: "Trace example" }).first().click();
  await page
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: "Trace example" })
    .first()
    .waitFor();
  await checkTimeline(page);
  await command("Open Recorded Step in Draft");
  const draft = page
    .locator(".tab.active:visible")
    .filter({ hasText: "trace_example.yaml" });
  await draft.waitFor();
  const cursor = page
    .locator(".statusbar-item:visible")
    .filter({ hasText: /Ln \d+, Col \d+/ })
    .first();
  // Insert a blank line above both identical conditions. Check the caret
  // before and after the edit so we know the recorded positions are stale.
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ArrowLeft");
  await cursor.filter({ hasText: /Ln 1, Col 1\b/ }).waitFor();
  await page.keyboard.press("Enter");
  await cursor.filter({ hasText: /Ln 2, Col 1\b/ }).waitFor();
  const dirty = draft.and(page.locator(".dirty"));
  await dirty.waitFor();
  await command("Show Recorded Runs (Traces)");
  await rows.filter({ hasText: "Finished" }).first().click();
  const status = page
    .locator(".statusbar-item:visible")
    .filter({ hasText: /Finished.*\d+\/\d+/ })
    .first();
  await status.waitFor();
  await command("Inspect Recorded Variables");
  await rows
    .filter({ hasText: /count\D*37(?!\d)/ })
    .first()
    .waitFor();
  await rows
    .filter({ hasText: /hallway_score.*Number hidden/ })
    .first()
    .waitFor();
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "hidden" });
  const issue = status.filter({ hasText: "Not passed" });
  const previous = "Previous Failed Step or Unmet Condition";
  const initialLine = (await cursor.innerText()).match(/Ln \d+,/)[0];
  await command(previous);
  await issue.waitFor();
  await cursor.filter({ hasNotText: initialLine }).waitFor();
  const later = await issue.innerText();
  const [, line, column] = (await cursor.innerText()).match(
    /Ln (\d+), Col (\d+)/,
  );
  await command(previous);
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: /Finished.*Not passed/ })
    .filter({ hasNotText: later })
    .first()
    .waitFor();
  await command("Next Failed Step or Unmet Condition");
  await status.filter({ hasText: later }).waitFor();
  await cursor.filter({ hasText: `Ln ${line}, Col ${column}` }).waitFor();
  await command("Open Recorded Step in Draft");
  await dirty.waitFor();
  await cursor
    .filter({ hasText: new RegExp(`Ln ${Number(line) + 1}, Col ${column}\\b`) })
    .waitFor();
  await page.keyboard.press("ControlOrMeta+z");
  await draft.and(page.locator(":not(.dirty)")).waitFor();
  console.log(
    "Inspected a recorded variable and followed the second unmet condition to its shifted draft line",
  );
}

async function checkTimeline(page) {
  const run = page
    .locator(".sidebar .monaco-list-row:visible")
    .filter({ hasText: "Finished" })
    .first();

  // Something else can take the focus while the view opens, and then the view is
  // not there. Ask for it again, with more patience every time.
  for (const timeout of [3000, 6000, undefined]) {
    await runCommand(page, "Focus on Timeline View");
    try {
      await run.waitFor({ timeout });
      break;
    } catch (error) {
      if (!timeout || error.name !== "TimeoutError") throw error;
    }
  }
  await run.click();

  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: /Finished.*\d+\/\d+/ })
    .first()
    .waitFor();
  console.log("Opened a saved script run from Explorer Timeline");
}
