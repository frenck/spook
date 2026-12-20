import { writeFileSync } from "node:fs";
import { join } from "node:path";

const receiver = "porch_receiver.yaml";
const caller = "porch_launch.yaml";

export function installScriptLaunch(project) {
  // Match the registered script from installDraftPair, with a distinct local
  // field name so F12 cannot accidentally pass by opening the managed copy.
  writeFileSync(
    join(project, "scripts", receiver),
    `alias: Porch receiver
fields:
  old_room:
    name: Local porch room
    required: true
    selector:
      text: {}
  porch_color:
    name: Color
    selector:
      text: {}
sequence: []
`,
  );
  writeFileSync(
    join(project, "scripts", caller),
    `sequence:
  - action: script.turn_on
    target:
      entity_id: script.porch_receiver
    data:
      variables:
        old_room: patio
`,
  );
}

async function openCaller(page) {
  const picker = page.locator(".quick-input-widget");
  const input = picker.locator("input").first();
  const choices = picker.locator(".monaco-list-row:visible");
  const lines = page.locator(".monaco-editor .view-line:visible");
  const tab = (name) =>
    page.locator(".tab.active:not(.dirty)").filter({ hasText: name });

  await page.keyboard.press("ControlOrMeta+p");
  await input.fill(caller);
  await choices.filter({ hasText: caller }).first().click();
  await tab(caller).waitFor();
  return { input, choices, lines, tab };
}

export async function checkScriptEntity(page) {
  const { lines, tab } = await openCaller(page);
  await lines
    .filter({
      hasText: /entity_id:\s*script\.(?:porch_receiver|renamed_porch)\b/,
    })
    .click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("F12");
  await tab(receiver).waitFor();
  await lines.filter({ hasText: "Local porch room" }).waitFor();
  await page.keyboard.press("ControlOrMeta+w");
  await tab(receiver).waitFor({ state: "hidden" });
  console.log("Followed a script.turn_on entity to the local script file");
}

export async function checkScriptLaunch(page) {
  await checkScriptEntity(page);
  const { input, choices, lines, tab } = await openCaller(page);
  await lines.filter({ hasText: "old_room: patio" }).click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("F12");
  await tab(receiver).waitFor();
  await lines.filter({ hasText: "Local porch room" }).waitFor();
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: /Ln 3, Col 3\b/ })
    .first()
    .waitFor();

  await page.keyboard.press("F1");
  await input.fill(">Peek References");
  await choices.filter({ hasText: "Peek References" }).first().click();
  const peek = page.locator(".peekview-widget:visible");
  await peek.filter({ hasText: caller }).waitFor();
  const rows = peek.locator(".monaco-list-row:visible");
  const file = rows.filter({ hasText: caller }).first();
  if (
    (await file.isVisible()) &&
    (await file.getAttribute("aria-expanded")) === "false"
  )
    await file.locator(".monaco-tl-twistie").click();
  await rows
    .filter({ hasText: /old_room:\s*patio/ })
    .first()
    .waitFor();
  await page.keyboard.press("Escape");
  await peek.waitFor({ state: "hidden" });
  await tab(receiver).waitFor();
  await page.keyboard.press("ControlOrMeta+w");
  if (await tab(caller).isVisible())
    await page.keyboard.press("ControlOrMeta+w");
  console.log(
    "Followed a script.turn_on input to its local declaration and back",
  );
}
