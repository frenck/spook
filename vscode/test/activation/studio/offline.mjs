import { renameView } from "../rename-view.mjs";
import { openFile, revertFile, runCommand } from "../palette.mjs";

// Exercise local configuration editing in a fresh, trusted code-server folder.
export async function offline(page) {
  const { rows, lines, picker } = await offlineIncludes(page);
  await openFile(page, "porch-template.yaml");
  const sensor = lines.filter({ hasText: "name: Porch temperature" }).first();
  await sensor.click();
  await command("Spook", "Generate ID");
  const identifier = lines
    .filter({ hasText: /unique_id:\s+[0-9a-f-]{36}/ })
    .first();
  await identifier.waitFor();
  await sensor.click();
  await command("Spook", "Generate ID");
  await page
    .getByText(/Place the cursor on an empty ID/)
    .first()
    .waitFor();
  await sensor.click();
  await page.keyboard.press("ControlOrMeta+z");
  await identifier.waitFor({ state: "hidden" });
  await page
    .locator(".tab.active:not(.dirty)")
    .filter({ hasText: "porch-template.yaml" })
    .waitFor();
  console.log("Generated a template entity ID once and undid the edit offline");
  await openFile(page, "configuration.yaml");
  await lines.filter({ hasText: "automations.yaml" }).first().click();

  // Go to Definition should follow !include without a connected home.
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("F12");
  await lines
    .filter({ hasText: /alias:\s{3}Studio\stest/ })
    .first()
    .waitFor();

  async function command(category, name) {
    await runCommand(page, category + ": " + name);
  }

  // Use Spook explicitly so a default YAML formatter cannot satisfy the test.
  await command("Spook", "Format Home Assistant YAML");
  await lines
    .filter({ hasText: /alias:\sStudio\stest/ })
    .first()
    .waitFor();

  const tab = (state) =>
    page.locator(".tab.active" + state).filter({ hasText: "automations.yaml" });
  await tab(".dirty").waitFor();
  await page.keyboard.press("ControlOrMeta+s");
  await tab(":not(.dirty)").waitFor();

  // Insert a trigger into the empty list, then undo both edits back to the saved file.
  await lines.filter({ hasText: "triggers: []" }).first().click();
  await command("Spook", "Insert Snippet…");
  await rows.filter({ hasText: "State trigger" }).first().click();
  await page.keyboard.press("Escape");
  await lines.filter({ hasText: "trigger: state" }).first().waitFor();

  await lines.filter({ hasText: "trigger: state" }).first().click();
  await command("Spook", "Generate ID");
  await lines
    .filter({
      hasText: /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/,
    })
    .first()
    .waitFor();

  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("ControlOrMeta+z");
  await lines.filter({ hasText: "triggers: []" }).first().waitFor();
  await tab(":not(.dirty)").waitFor();

  // Use only this unsaved automation. Its trigger is absent from the home.
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(
    "- triggers: [{trigger: sun, event: sunset, id: evening_light}]\n  conditions: [{condition: template, value_template: \"{{ trigger.id == 'eve' }}\"}]",
  );
  const comparison = lines.filter({ hasText: "trigger.id" }).first();
  await comparison.click();
  await page.keyboard.press("End");
  for (let i = 0; i < "' }}\"}]".length; i++)
    await page.keyboard.press("ArrowLeft");
  const trigger = page
    .locator(".suggest-widget .monaco-list-row:visible")
    .filter({ hasText: "evening_light" })
    .first();
  await requestSuggestions(page, trigger);
  await trigger.click();
  await lines
    .filter({ hasText: /trigger\.id.*'evening_light'/ })
    .first()
    .waitFor();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("F12");
  await page
    .locator(".statusbar-item")
    .filter({ hasText: /Ln 1, Col 48\b/ })
    .first()
    .waitFor();
  await revertFile(page, "automations.yaml");
  await lines.filter({ hasText: "triggers: []" }).first().waitFor();
  console.log(
    "Completed and followed a trigger ID from the unsaved automation in Jinja offline",
  );

  await command("Spook", "Check Configuration Includes");
  await rows
    .filter({ hasText: "YAML syntax" })
    .filter({ hasText: "shared-steps.yaml" })
    .filter({ hasText: "scripts/morning.yaml" })
    .filter({ hasText: "scripts/evening.yaml" })
    .first()
    .click();
  await lines.filter({ hasText: "delay: [1}" }).first().click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("- delay: 1");
  await page.keyboard.press("ControlOrMeta+s");
  await page
    .locator(".tab.active:not(.dirty)")
    .filter({ hasText: "shared-steps.yaml" })
    .waitFor();
  console.log(
    "Found and fixed a syntax error in a closed fragment shared by two scripts",
  );
  await command("Spook", "Go to Including File");
  await rows.filter({ hasText: /^scripts\/morning\.yaml/ }).waitFor();
  await rows.filter({ hasText: /^scripts\/evening\.yaml/ }).click();
  await page
    .locator(".tab.active")
    .filter({ hasText: "evening.yaml" })
    .waitFor();
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: /Ln 1, Col 40 \(20 selected\)/ })
    .first()
    .waitFor();
  console.log("Selected the Evening script's shared include from both parents");

  await openFile(page, "arrival.yaml");
  await lines.filter({ hasText: "seconds: 5" }).first().click();
  await page.keyboard.press("Home");
  // Start before the key so the existing prefix doesn't filter out other units.
  const milliseconds = page
    .locator(".suggest-widget .monaco-list-row:visible")
    .filter({ hasText: "milliseconds" })
    .first();
  await requestSuggestions(page, milliseconds);
  await milliseconds.click();
  await lines.filter({ hasText: "milliseconds: 5" }).first().waitFor();
  await page.keyboard.press("ControlOrMeta+z");
  await lines.filter({ hasText: "seconds: 5" }).first().waitFor();
  console.log("Replaced a delay unit offline and preserved its value");

  // Verify the exact Home Assistant validation path, including the step index.
  await lines.filter({ hasText: "seconds: 5" }).first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  const context = page.context();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: new URL(page.url()).origin,
  });
  try {
    await command("Spook", "Copy YAML Path");
    await page.waitForFunction(
      async (expected) => (await navigator.clipboard.readText()) === expected,
      "data['sequence'][1]['delay']['seconds']",
      { polling: 100 },
    );
  } finally {
    await context.clearPermissions();
  }
  console.log("Copied the nested delay path from an offline script");

  await lines.filter({ hasText: "room: kitchen" }).first().click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("ControlOrMeta+i");
  await page
    .locator(".monaco-hover:visible")
    .filter({ hasText: "Local script" })
    .first()
    .waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Home");
  const option = (name) =>
    page
      .locator(".suggest-widget .monaco-list-row:visible")
      .getByText(name, { exact: true })
      .first();
  const greeting = option("greeting");
  await requestSuggestions(page, greeting);
  await greeting.click();
  const changed = lines.filter({ hasText: "greeting: kitchen" }).first();
  await changed.waitFor();
  await page.keyboard.press("End");
  await page.keyboard.press("Shift+Home");
  await page.keyboard.insertText("greeting: ca");
  const casual = option("casual");
  await requestSuggestions(page, casual);
  await casual.click();
  await lines.filter({ hasText: "greeting: casual" }).first().waitFor();
  await revertFile(page, "arrival.yaml");
  await lines.filter({ hasText: "room: kitchen" }).first().click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  console.log(
    "Completed and explained inputs from a separate script file offline",
  );
  await page.keyboard.press("F12");
  await page
    .locator(".tab.active")
    .filter({ hasText: "welcome.yaml" })
    .waitFor();
  await lines.filter({ hasText: "Greeting location" }).first().waitFor();
  await page
    .locator(".statusbar-item")
    .filter({ hasText: /Ln 2, Col 3/ })
    .first()
    .waitFor();
  console.log("Followed a script input to its YAML declaration offline");

  // The target dashboard has never been opened. Completion and definition
  // must find its second view through the local dashboard declarations.
  await openFile(page, "entry.yaml");
  await lines.filter({ hasText: "navigation_path:" }).first().click();
  await page.keyboard.press("End");
  for (let i = 0; i < "tchen".length; i++)
    await page.keyboard.press("ArrowLeft");
  const suggestion = page
    .locator(".suggest-widget .monaco-list-row:visible")
    .filter({ hasText: "/rooms-board/kitchen" })
    .first();
  await requestSuggestions(page, suggestion);
  await page.keyboard.press("Escape");

  await lines.filter({ hasText: "action: navigate" }).first().click();
  await page.keyboard.press("End");
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Control+Space");
  await page
    .locator(".suggest-widget .monaco-list-row:visible")
    .filter({ hasText: "Navigate" })
    .first()
    .waitFor();
  await page.keyboard.press("Escape");
  console.log("Suggested a dashboard tap action offline");

  const quoted = lines.filter({ hasText: "show_state: 'f'" }).first();
  await quoted.click();
  await page.keyboard.press("End");
  for (const _ of "' # keep") await page.keyboard.press("ArrowLeft");
  const disabled = page
    .locator(".suggest-widget .monaco-list-row:visible")
    .filter({ hasText: /false/ })
    .first();
  await requestSuggestions(page, disabled);
  await disabled.dblclick();
  await lines.filter({ hasText: "show_state: false # keep" }).first().waitFor();
  await page.keyboard.press("ControlOrMeta+z");
  await quoted.waitFor();
  console.log("Completed and undid a quoted dashboard boolean offline");

  // Start on the card's name, away from the destination. Enter must select
  // the reference in this file, leaving the destination dashboard unopened.
  await lines.filter({ hasText: "name: Open kitchen" }).first().click();
  await command("Spook", "Show Dashboard References");
  const destination = "/rooms-board/kitchen";
  await rows.first().filter({ hasText: destination }).waitFor();
  await page.keyboard.press("Enter");
  await picker.waitFor({ state: "hidden" });
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: /Ln 9, Col (?:28|48) \(20 selected\)/ })
    .first()
    .waitFor();
  await page
    .locator(".tab.active:not(.dirty)")
    .filter({ hasText: "entry.yaml" })
    .waitFor();
  console.log("Selected a navigation path from its dashboard card offline");

  await lines.filter({ hasText: "navigation_path:" }).first().click();

  // A typo in the same file should offer the unopened view as a correction.
  await page.keyboard.press("End");
  await page.keyboard.press("Backspace");
  const link = lines.filter({ hasText: "navigation_path:" }).first();
  await page
    .locator(".monaco-editor .squiggly-warning:visible")
    .first()
    .waitFor();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ControlOrMeta+.");
  const fix = page
    .locator(".action-widget .monaco-list-row:visible")
    .filter({
      hasText:
        "Change view link from “/rooms-board/kitche” to “/rooms-board/kitchen”",
    })
    .first();
  await fix.click();
  await lines.filter({ hasText: "/rooms-board/kitchen" }).first().waitFor();
  await link.click();
  await page.keyboard.press("End");
  console.log("Corrected a missing view link using a dashboard quick fix");
  // A URL copied from the browser may encode individual view characters.
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.insertText("%6E");
  await lines.filter({ hasText: "/rooms-board/kitche%6E" }).first().waitFor();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("F12");
  await page.locator(".tab.active").filter({ hasText: "rooms.yaml" }).waitFor();
  await lines.filter({ hasText: "Kitchen lights" }).first().waitFor();
  await page
    .locator(".statusbar-item")
    .filter({ hasText: /Ln 6, Col / })
    .first()
    .waitFor();

  await renameView(page, "kitchen", "dining", "entry.yaml", true);
  console.log("Verified a reviewed F2 rename across YAML dashboard files");

  // Search from the declaration, with the cursor inside the path scalar.
  await lines.filter({ hasText: "path: dining" }).first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await command("References", "Find All References");
  const sidebar = page.locator(".sidebar:visible");
  await sidebar
    .getByText(/^References?(?: Search Results)?$/i)
    .first()
    .waitFor();
  const results = sidebar.locator(".monaco-list-row:visible");
  const entry = results.filter({ hasText: "entry.yaml" }).first();
  await entry.waitFor();
  if ((await entry.getAttribute("aria-expanded")) === "false")
    await entry.locator(".monaco-tl-twistie").click();
  await results.filter({ hasText: "/rooms-board/dining" }).first().waitFor();
  console.log(
    "Verified offline completion, navigation and references between YAML dashboards",
  );
}

async function requestSuggestions(page, suggestion) {
  // Providers are registered once the opened file is recognized.
  for (let attempt = 0; ; attempt++) {
    await page.keyboard.press("Control+Space");
    try {
      await suggestion.waitFor({ timeout: 1000 });
      break;
    } catch (error) {
      if (attempt === 5 || error.name !== "TimeoutError") throw error;
      await page.keyboard.press("Escape");
    }
  }
}

export async function offlineIncludes(page, workbench = page) {
  const picker = workbench.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
  await openFile(page, "configuration.yaml", { workbench });

  // Request tag completions before the path, leaving the include intact.
  const lines = workbench.locator(".monaco-editor .view-line:visible");
  await lines.filter({ hasText: "automations.yaml" }).first().click();
  await page.keyboard.press("End");
  for (const char of " automations.yaml")
    await page.keyboard.press("ArrowLeft");
  await requestSuggestions(
    page,
    workbench
      .locator(".suggest-widget .monaco-list-row:visible")
      .filter({ hasText: "!include_dir_named" })
      .first(),
  );
  await page.keyboard.press("Escape");

  return { rows, lines, picker };
}
