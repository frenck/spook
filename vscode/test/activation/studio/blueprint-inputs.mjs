import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { reviewFix } from "../review.mjs";
import { installBlueprint } from "../hallway/blueprint-home.mjs";

const instance = "motion-instance.yaml";
const definition = "motion-source.yaml";
const options = "motion-options.yaml";

export function installBlueprintInputs(project) {
  installBlueprint(project);
  // Keep porch.yaml unique for the mixed workspace checks.
  const folder = join(project, "blueprints/automation/test");
  renameSync(join(folder, "porch.yaml"), join(folder, definition));
  mkdirSync(join(project, "packages"), { recursive: true });
  writeFileSync(
    join(project, "packages", instance),
    `automation:
  - use_blueprint:
      path: test/${definition}
      input:
        delay: 5
`,
  );
  writeFileSync(
    join(project, "packages", "motion-include.yaml"),
    `automation:
  - use_blueprint:
      path: test/${definition}
      input: !include ../${options}
`,
  );
  writeFileSync(
    join(project, options),
    "motion_sensor: input_boolean.porch_light_away\n",
  );
}

export async function checkBlueprintInputs(page) {
  const picker = page.locator(".quick-input-widget");
  const lines = page.locator(".monaco-editor .view-line:visible");
  const sensor = lines.filter({ hasText: "motion_sensor:" });
  async function open(name) {
    await page.keyboard.press("ControlOrMeta+p");
    await picker.locator("input").first().fill(name);
    await picker
      .locator(".monaco-list-row:visible")
      .filter({ hasText: name })
      .first()
      .click();
  }
  async function revert() {
    await page.keyboard.press("F1");
    await picker.locator("input").first().fill(">File: Revert File");
    await picker
      .locator(".monaco-list-row:visible")
      .filter({ hasText: "Revert File" })
      .first()
      .click();
    await page
      .locator(".tab.active:not(.dirty)")
      .filter({ hasText: definition })
      .waitFor();
  }

  // Write a whole filter by choosing names. A new line asks for suggestions.
  // A choice has to leave the cursor where the next one goes, with its
  // suggestions already open.
  async function writeFilter() {
    const suggestions = page.locator(
      ".suggest-widget .monaco-list-row:visible",
    );
    // Faster than a person, the list would close on the end of the Enter.
    async function newLine() {
      await page.keyboard.press("Enter");
      await page.waitForTimeout(300);
      await page.keyboard.press("Control+Space");
    }
    async function choose(typed, name) {
      await suggestions.first().waitFor();
      await page.keyboard.type(typed, { delay: 50 });
      await suggestions
        .filter({ has: page.getByText(name, { exact: true }) })
        .first()
        .click();
    }

    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.insertText("blueprint: {}");
    await page.keyboard.press("ControlOrMeta+a");
    await page.evaluate(() => {
      const clipboardData = new DataTransfer();
      clipboardData.setData(
        "text/plain",
        "blueprint:\n  domain: automation\n  input:\n    shade:\n      selector:\n        entity:",
      );
      document.activeElement.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await lines.filter({ hasText: /^\s*entity:$/ }).waitFor();
    await newLine();
    await choose("fil", "filter");
    await choose("dom", "domain");
    await choose("cov", "cover");
    await lines.filter({ hasText: /^\s{12}domain:\scover$/ }).waitFor();
    await newLine();
    await choose("dev", "device_class");
    await choose("cur", "curtain");
    await lines.filter({ hasText: /^\s{12}device_class:\scurtain$/ }).waitFor();
    await page.keyboard.press("Escape");
    console.log("Wrote a selector filter by choosing its options and values");
  }

  async function followInput(checkSelector = false) {
    await page.keyboard.press("F12");
    await page.locator(".tab.active").filter({ hasText: definition }).waitFor();
    await lines.filter({ hasText: "name: Motion sensor" }).waitFor();
    await page
      .locator(".statusbar-item:visible")
      .filter({ hasText: /Ln 5, Col 5\b/ })
      .first()
      .waitFor();
    if (checkSelector) {
      await lines.filter({ hasText: /^\s*entity:\s*$/ }).click();
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Shift+Home");
      await page.keyboard.insertText("          mul");
      await lines
        .filter({ hasText: /^\s*mul$/ })
        .first()
        .waitFor();
      await page.keyboard.press("Control+Space");
      await page
        .locator(".suggest-widget .monaco-list-row:visible")
        .filter({ hasText: "multiple" })
        .first()
        .click();
      const multiple = lines.filter({ hasText: /^\s*multiple:/ });
      await multiple.filter({ hasText: /multiple:\s*$/ }).click();
      await page.keyboard.press("End");
      await page.keyboard.press("Control+Space");
      await page
        .locator(".suggest-widget .monaco-list-row:visible")
        .getByText("true", { exact: true })
        .first()
        .click();
      await multiple.filter({ hasText: "multiple: true" }).click();
      await page.keyboard.press("Home");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ControlOrMeta+k");
      await page.keyboard.press("ControlOrMeta+i");
      await page
        .locator(".monaco-hover:visible")
        .filter({ hasText: "Allow more than one selection" })
        .first()
        .waitFor();
      await page.keyboard.press("Escape");
      await revert();
      await multiple.waitFor({ state: "hidden" });

      await writeFilter();
      await revert();
    }
    await page.keyboard.press("ControlOrMeta+w");
  }
  await open(instance);
  async function focusMissingInput() {
    await lines.filter({ hasText: "input:" }).click();
    await page.keyboard.press("End");
    for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowLeft");
    await page
      .locator(".monaco-editor .squiggly-warning:visible")
      .first()
      .waitFor();
  }
  await focusMissingInput();
  await reviewFix(page, "Review missing blueprint inputs…", async () => {
    await page
      .locator(".tab.active:not(.dirty)")
      .filter({ hasText: instance })
      .waitFor();
  });
  await sensor.first().click();
  await page.keyboard.press("ControlOrMeta+z");
  await sensor.waitFor({ state: "hidden" });
  await focusMissingInput();
  await page.keyboard.press("ControlOrMeta+.");
  await page
    .locator(".action-widget .monaco-list-row:visible")
    .filter({ hasText: "Insert required blueprint inputs · motion_sensor" })
    .click();
  await sensor.waitFor();
  await page.keyboard.press("Escape");
  await lines.filter({ hasText: "delay: 5" }).waitFor();
  await sensor.click();
  await page.keyboard.press("End");
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowLeft");
  await followInput();
  await page
    .locator(".tab.active.dirty")
    .filter({ hasText: instance })
    .waitFor();
  await sensor.click();
  await page.keyboard.press("ControlOrMeta+z");
  await sensor.waitFor({ state: "hidden" });
  await page
    .locator(".tab.active:not(.dirty)")
    .filter({ hasText: instance })
    .waitFor();
  await page.keyboard.press("ControlOrMeta+w");
  await open(options);
  await sensor.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await followInput(true);
  // F12 can replace an unmodified preview tab.
  await page
    .locator(".tab.active")
    .filter({ hasText: definition })
    .waitFor({ state: "hidden" });
  if (
    await page.locator(".tab.active").filter({ hasText: options }).isVisible()
  )
    await page.keyboard.press("ControlOrMeta+w");
  console.log(
    "Inserted a required blueprint input and followed inline and included keys to their declaration offline",
  );
}
