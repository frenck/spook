import assert from "node:assert/strict";

export async function checkComparedInputs(page, home) {
  assert.match(home.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  for (const dim_level of [37, 82]) {
    const response = await fetch(
      home.url + "/api/services/script/input_example",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer " + home.token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          dim_level,
          note: "private-note-" + dim_level,
          secret_code: 951400 + dim_level,
        }),
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      },
    );
    assert.ok(
      response.ok,
      "Could not record script inputs (" + response.status + ")",
    );
  }

  const picker = page.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
  async function command(name, category = "Spook") {
    await page.keyboard.press("F1");
    await picker
      .locator("input")
      .first()
      .fill(">" + category + ": " + name);
    await rows.filter({ hasText: name }).first().click();
  }
  await command("Open Script");
  await rows.filter({ hasText: "Input example" }).first().click();
  const draft = page
    .locator(".tab.active")
    .filter({ hasText: "input_example.yaml" });
  await draft.waitFor();
  await command("Show Recorded Runs");
  const finished = rows.filter({ hasText: "Finished" });
  await finished.nth(1).waitFor();
  await finished.first().click();
  const trace = page
    .locator(".statusbar-item:visible")
    .filter({ hasText: /Finished.*\d+\/\d+/ });
  await trace.waitFor();
  await command("Compare Recorded Runs");
  await finished.first().click();

  const diff = page.locator(".monaco-diff-editor:visible").first();
  const lines = diff
    .locator(".view-line:visible")
    .filter({ hasText: "dim_level" });
  for (const level of [/\b37\b/, /\b82\b/])
    await lines.filter({ hasText: level }).first().waitFor();
  assert.ok(
    !/private-note-|951437|951482/.test(await diff.innerText()),
    "Private script inputs appeared in the comparison",
  );

  await command("Close Editor", "View");
  await diff.waitFor({ state: "hidden" });
  await trace.waitFor();
  await command("Close Editor", "View");
  await draft.waitFor();
  await command("Close Editor", "View");
  await draft.waitFor({ state: "hidden" });
  console.log(
    "Compared two recorded dim levels without exposing private script inputs",
  );
}
