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
    await page.keyboard.press("F1");
    await picker
      .locator("input")
      .first()
      .fill(">Spook: " + name);
    await rows.filter({ hasText: name }).first().click();
  }
  await command("Open Script");
  await rows.filter({ hasText: "Trace example" }).first().click();
  await page
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: "Trace example" })
    .first()
    .waitFor();
  await command("Show Recorded Runs");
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
  await command(previous);
  await issue.waitFor();
  const later = await issue.innerText();
  await command(previous);
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: /Finished.*Not passed/ })
    .filter({ hasNotText: later })
    .first()
    .waitFor();
  await command("Next Failed Step or Unmet Condition");
  await status.filter({ hasText: later }).waitFor();
  console.log(
    "Inspected a recorded variable and stepped between unmet conditions",
  );
}
