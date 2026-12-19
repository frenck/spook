import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { join } from "node:path";

export function installDraftPair(config) {
  appendFileSync(
    join(config, "scripts.yaml"),
    `
porch_receiver:
  alias: Porch receiver
  fields:
    old_room:
      name: Room
      required: true
      selector:
        text: {}
  sequence:
    - stop: Done
porch_caller:
  alias: Porch caller
  sequence:
    - action: script.porch_receiver
      data:
        old_room: kitchen
`,
  );
}

async function stored(home, id) {
  assert.match(home.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const response = await fetch(home.url + "/api/config/script/config/" + id, {
    headers: { Authorization: "Bearer " + home.token },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, 200);
  return response.json();
}

export async function checkDraftPair(page, home) {
  const receiver = await stored(home, "porch_receiver");
  const caller = await stored(home, "porch_caller");
  const picker = page.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
  const line = (hasText) =>
    page
      .locator(".monaco-editor .view-line:visible")
      .filter({ hasText })
      .first();
  const tab = (name) =>
    page.locator(".tab").filter({ hasText: "porch_" + name + ".yaml" });
  async function command(category, name) {
    await page.keyboard.press("F1");
    await picker
      .locator("input")
      .first()
      .fill(">" + category + ": " + name);
    await rows.filter({ hasText: name }).first().click();
  }
  async function edit(name, text) {
    await command("Spook", "Open Script");
    await rows
      .filter({ hasText: "Porch " + name })
      .first()
      .click();
    await line("old_room:").click();
    await page.keyboard.press("End");
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+End");
    await page.keyboard.insertText(text);
    await tab(name).and(page.locator(".active.dirty")).waitFor();
  }

  await edit("receiver", "new_room:");
  await line("new_room:").waitFor();
  await page.keyboard.press("ControlOrMeta+Home");
  await edit("caller", "new_");
  await page.keyboard.press("Control+Space");
  await page
    .locator(".suggest-widget .monaco-list-row:visible")
    .filter({ hasText: "new_room" })
    .first()
    .click();
  // A plain editor word suggestion would not insert the YAML separator.
  await page.keyboard.insertText("kitchen");
  await line("new_room: kitchen").waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("F12");
  await tab("receiver").and(page.locator(".active.dirty")).waitFor();
  await line("new_room:").waitFor();
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: /Ln 3, Col 3\b/ })
    .first()
    .waitFor();
  assert.deepEqual(await stored(home, "porch_receiver"), receiver);
  assert.deepEqual(await stored(home, "porch_caller"), caller);

  for (const name of ["receiver", "caller"]) {
    await tab(name).click();
    await command("File", "Revert File");
    await tab(name).and(page.locator(".active:not(.dirty)")).waitFor();
    await line("old_room:").waitFor();
  }
  console.log(
    "Completed and followed an unsaved script input across two drafts without publishing",
  );
}
