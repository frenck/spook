import { writeFileSync } from "node:fs";
import { join } from "node:path";

export function installScriptBack(project) {
  writeFileSync(
    join(project, "scripts", "porch_notice.yaml"),
    `fields:
  greeting:
    name: Porch greeting
    selector:
      text: {}
sequence:
  - action: persistent_notification.create
    data:
      message: "{{ greeting }}"
`,
  );
  writeFileSync(
    join(project, "packages", "porch-caller.yaml"),
    `automation:
  - alias: Porch notices
    triggers:
      - trigger: sun
        event: sunset
    actions:
      - action: script.porch_notice
        data:
          greeting: First visit
      - action: script.porch_notice
        data:
          greeting: Second visit
`,
  );
}

export async function checkScriptBack(page) {
  const picker = page.locator(".quick-input-widget");
  const lines = page.locator(".monaco-editor .view-line:visible");
  const tab = (file, state = "") =>
    page.locator(".tab.active" + state).filter({ hasText: file });
  const cursor = (position) =>
    page
      .locator(".statusbar-item:visible")
      .filter({ hasText: position })
      .first();
  async function pick(shortcut, query, label) {
    await page.keyboard.press(shortcut);
    await picker.locator("input").first().fill(query);
    await picker
      .locator(".monaco-list-row:visible")
      .filter({ hasText: label })
      .first()
      .click();
  }
  async function hint(name) {
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.press("ControlOrMeta+i");
    const hover = page
      .locator(".monaco-hover:visible")
      .filter({ hasText: "Local script" })
      .filter({ hasText: name })
      .first();
    await hover.waitFor();
    await page.keyboard.press("Escape");
    await hover.waitFor({ state: "hidden" });
  }

  const caller = "porch-caller.yaml";
  const script = "porch_notice.yaml";
  await pick("ControlOrMeta+p", caller, caller);
  await tab(caller).waitFor();
  // Two calls share this key. Returning only to the same file is insufficient.
  await lines.filter({ hasText: "greeting: Second visit" }).click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  const callSite = cursor(/Ln 12, Col 12\b/);
  await callSite.waitFor();
  await hint("Porch greeting");
  await page.keyboard.press("F12");
  await tab(script).waitFor();
  await cursor(/Ln 2, Col 3\b/).waitFor();

  await lines.filter({ hasText: "name: Porch greeting" }).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" at dusk");
  await tab(script, ".dirty").waitFor();
  await pick("F1", ">Go Back", "Go Back");
  await tab(caller).waitFor();
  await callSite.waitFor();
  await hint("Porch greeting at dusk");

  await page.keyboard.press("ControlOrMeta+w");
  await page.locator(".tab.dirty").filter({ hasText: script }).click();
  await tab(script, ".dirty").waitFor();
  await lines.filter({ hasText: "Porch greeting at dusk" }).click();
  await pick("F1", ">File: Revert File", "Revert File");
  await lines
    .filter({ hasText: "Porch greeting at dusk" })
    .waitFor({ state: "hidden" });
  await tab(script, ":not(.dirty)").waitFor();
  await page.keyboard.press("ControlOrMeta+w");
  await tab(script).waitFor({ state: "hidden" });
  console.log(
    "Returned to the exact automation call and read the unsaved script field name offline",
  );
}
