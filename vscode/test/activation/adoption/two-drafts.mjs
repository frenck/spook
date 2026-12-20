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
    porch_color:
      name: Color
      required: false
      selector:
        text: {}
  sequence:
    - variables:
        reply:
          room: porch
    - stop: Done
      response_variable: reply
porch_caller:
  alias: Porch caller
  sequence:
    - action: script.porch_receiver
      data:
        old_room: kitchen
        porch_color: amber
      response_variable: porch_reply
    - stop: "{{ porch_reply.room }}"
`,
  );
}

async function readHome(home, path) {
  assert.match(home.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const response = await fetch(home.url + "/api/" + path, {
    headers: { Authorization: "Bearer " + home.token },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, 200);
  return response.json();
}

function stored(home, id) {
  return readHome(home, "config/script/config/" + id);
}

export async function checkDraftPair(page, home) {
  const receiver = await stored(home, "porch_receiver");
  const caller = await stored(home, "porch_caller");
  const picker = page.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
  const suggestion = (hasText) =>
    page
      .locator(".suggest-widget .monaco-list-row:visible")
      .filter({ hasText })
      .first();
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
    await rows.first().filter({ hasText: name }).waitFor();
    await page.keyboard.press("Enter");
    if (!name.startsWith("Open ")) await picker.waitFor({ state: "hidden" });
  }
  async function edit(name, text) {
    await command("Spook", "Open Script");
    await picker
      .locator("input")
      .first()
      .fill("Porch " + name);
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

  // Both Studio and the upgrade suite leave other saved drafts open.
  await command("View", "Close Saved Editors in Group");
  await edit("receiver", "roomName:");
  await line("roomName:").waitFor();
  await line("porch_color:").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.insertText("light_color:");
  await line("light_color:").waitFor();
  await page.keyboard.press("ControlOrMeta+Home");
  await edit("caller", "roomN");
  await page.keyboard.press("Control+Space");
  await suggestion("roomName").click();
  // A plain editor word suggestion would not insert the YAML separator.
  await page.keyboard.insertText("kitchen");
  await line("roomName: kitchen").waitFor();
  async function followInput() {
    await page.keyboard.press("Escape");
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("F12");
    await tab("receiver").and(page.locator(".active.dirty")).waitFor();
    await line("roomName:").waitFor();
    await page
      .locator(".statusbar-item:visible")
      .filter({ hasText: /Ln 3, Col 3\b/ })
      .first()
      .waitFor();
    await page.keyboard.press("ControlOrMeta+Home");
    await tab("caller").click();
    await tab("caller").and(page.locator(".active.dirty")).waitFor();
  }
  await followInput();

  // Launching the same script takes inputs inside data.variables. Accepting
  // the mapping must indent and trigger suggestions without another Ctrl+Space.
  await line("response_variable: porch_reply").click();
  await page.keyboard.press("End");
  for (const row of [
    "  - action: script.turn_on",
    "    target: {entity_id: script.porch_receiver}",
    "    data:",
    "      var",
  ]) {
    await page.keyboard.press("Enter");
    await page.keyboard.press("Shift+Home");
    await page.keyboard.insertText(row);
  }
  await page.keyboard.press("Control+Space");
  await suggestion("variables").click();
  await suggestion("roomName").click();
  await page.keyboard.insertText("patio");
  await line("roomName: patio").waitFor();
  await followInput();
  // Both callers see the new field, while the registered action still
  // advertises the original inputs to Home Assistant's remote checker.
  const services = await readHome(home, "services");
  const { fields } = services.find((entry) => entry.domain === "script")
    .services.porch_receiver;
  assert.equal(fields.old_room.required, true);
  assert.ok(Object.hasOwn(fields, "porch_color"));
  assert.ok(!Object.hasOwn(fields, "roomName"));
  assert.ok(!Object.hasOwn(fields, "light_color"));
  assert.deepEqual(await stored(home, "porch_receiver"), receiver);
  assert.deepEqual(await stored(home, "porch_caller"), caller);

  // Undo the temporary launch step before validating the original call.
  const launch = line("script.turn_on");
  await launch.click();
  for (let i = 0; i < 15 && (await launch.isVisible()); i++) {
    await page.keyboard.press("ControlOrMeta+z");
    await launch.waitFor({ state: "hidden", timeout: 100 }).catch(() => {});
  }
  await launch.waitFor({ state: "hidden" });
  await line("roomName: kitchen").waitFor();
  await line("script.porch_receiver").click();
  await command("Spook", "Validate Draft in Home Assistant");
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: "validation finding" })
    .first()
    .waitFor();
  // The token may span several syntax and diagnostic decorations.
  await line("script.porch_receiver").click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("ControlOrMeta+i");
  await page
    .locator(".monaco-hover:visible")
    .filter({
      hasText: "Home Assistant uses the saved version of script.porch_receiver",
    })
    .first()
    .waitFor();
  await page.keyboard.press("Escape");
  // Optional fields produce an informational diagnostic, even when every
  // required input is supplied. Show Hover also exposes markers without squiggles.
  await line("porch_color: amber").click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("ControlOrMeta+i");
  await page
    .locator(".monaco-hover:visible")
    .filter({ hasText: "no longer declares" })
    .filter({ hasText: "porch_color" })
    .first()
    .waitFor();
  await page.keyboard.press("Escape");
  // Inspect the use in Jinja without invoking either script.
  await line("porch_reply.room").click();
  await page.keyboard.press("Home");
  for (const char of 'stop: "{{ porch') await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("ControlOrMeta+i");
  await page
    .locator(".monaco-hover:visible")
    .filter({ hasText: "Action response" })
    .filter({ hasText: "runtime after script.porch_receiver" })
    .filter({ hasText: "does not run the action" })
    .first()
    .waitFor();
  await page.keyboard.press("Escape");
  const automation = await readHome(
    home,
    "config/automation/config/1234567890123",
  );
  await command("Spook", "Open Automation");
  await rows.filter({ hasText: "Browser smoke" }).first().click();
  await line("description: " + automation.description).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" pending validation");
  const active = page
    .locator(".tab.active")
    .filter({ hasText: "browser_smoke.yaml" });
  await active.and(page.locator(".dirty")).waitFor();
  await command("Spook", "Validate Open Drafts in Home Assistant");
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: "3 of 3 drafts checked" })
    .first()
    .waitFor();
  assert.deepEqual(
    await readHome(home, "config/automation/config/1234567890123"),
    automation,
  );
  assert.deepEqual(await stored(home, "porch_receiver"), receiver);
  assert.deepEqual(await stored(home, "porch_caller"), caller);
  console.log(
    "Validated an unsaved automation and two scripts together without publishing",
  );

  for (const name of ["receiver", "caller"]) {
    await tab(name).click();
    await tab(name).and(page.locator(".active.dirty")).waitFor();
    await line("roomName:").click();
    // Auto-indentation, the completion and its value can be separate edits.
    const clean = tab(name).and(page.locator(".active:not(.dirty)"));
    for (let i = 0; i < 10 && !(await clean.isVisible()); i++) {
      await page.keyboard.press("ControlOrMeta+z");
      await clean.waitFor({ timeout: 200 }).catch(() => {});
    }
    await clean.waitFor();
    await line("old_room:").waitFor();
  }
  console.log(
    "Completed and followed an unsaved script input across two drafts without publishing",
  );
}
