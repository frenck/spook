import assert from "node:assert/strict";
import { expect } from "playwright/test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Only the package file belongs to Home Assistant. The others use the same
// YAML language, so Spook must leave them alone in the editor menu.
export const mixedSecret = "example-only-value-472641";

export function checkSecretLogs(profile, token) {
  const root = join(profile, "logs");
  const logs = readdirSync(root, {
    recursive: true,
    withFileTypes: true,
  }).filter((entry) => entry.isFile() && entry.name.endsWith(".log"));
  assert.ok(
    logs.some((entry) => entry.name === "remoteexthost.log"),
    "Missing Studio extension host log",
  );
  for (const log of logs) {
    const bytes = readFileSync(join(log.parentPath, log.name));
    assert.ok(!bytes.includes(token), "App credential found in Studio logs");
    assert.ok(
      !bytes.includes(mixedSecret),
      "Secret fixture value found in Studio logs",
    );
  }
  console.log("Verified secret exclusion from", logs.length, "Studio logs");
}

// A linked package needs an automation or script for the live checks toolbar.
const script = `script:
  porch_wait:
    sequence:
      - condition: time
        after: "06:00:00"
      - delay: 1
`;
const select =
  'input_select:\n  porch_mode:\n    options:\n      - "on"\n      - "off"\n    initial: "off"\n';
export function installMixed(project) {
  writeFileSync(
    join(project, "secrets.yaml"),
    "porch_name: " + mixedSecret + "\n",
  );
  const configuration = join(project, "configuration.yaml");
  const elevation = "  elevation: 0";
  const original = readFileSync(configuration, "utf8");
  assert.ok(
    original.includes(elevation),
    "configuration.yaml has no elevation",
  );
  writeFileSync(
    configuration,
    original.replace(
      elevation,
      `${elevation}\n  packages: !include_dir_named packages`,
    ),
  );

  mkdirSync(join(project, "packages"), { recursive: true });
  writeFileSync(
    join(project, "packages", "porch.yaml"),
    "input_boolean:\n  porch_light_away:\n    name:   !secret\n" +
      select +
      script,
  );
  writeFileSync(
    join(project, "compose.yaml"),
    "services:\n  porch:\n    image: nginx:alpine\n    ports:\n      - '8080:80'\n",
  );
  writeFileSync(
    join(project, "unrelated.yaml"),
    "notes:\n  - Keep this file outside Home Assistant.\n",
  );
  mkdirSync(join(project, "esphome"), { recursive: true });
  writeFileSync(
    join(project, "esphome", "porch-node.yaml"),
    "esphome:\n  name: porch-node\n",
  );
}

export async function checkMixed(page, project, home) {
  const picker = page.locator(".quick-input-widget");
  const lines = page.locator(".monaco-editor .view-line:visible");

  async function open(name, path = name) {
    await page.keyboard.press("ControlOrMeta+p");
    await picker.locator("input").first().fill(path);
    await picker
      .locator(".monaco-list-row:visible")
      .filter({ hasText: name })
      .first()
      .click();
  }

  const toolbar = page.locator(
    ".editor-actions:visible [aria-label^='Start Live Checks in File']:visible",
  );
  await open("porch.yaml", "packages/porch.yaml:1");
  await page.locator(".tab.active").filter({ hasText: "porch.yaml" }).waitFor();
  await toolbar.first().waitFor();
  await page.keyboard.press("ControlOrMeta+Home");
  await lines.filter({ hasText: "input_boolean:" }).first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Control+Space");
  const rows = page.locator(".suggest-widget .monaco-list-row:visible");
  await rows
    .filter({ hasText: "input_boolean" })
    .filter({ hasText: "Home Assistant" })
    .first()
    .waitFor();
  await page.keyboard.press("Escape");

  await lines.filter({ hasText: "!secret" }).first().click();
  await page.keyboard.press("End");
  const error = page.locator(".monaco-editor .squiggly-error:visible").first();
  await error.waitFor();
  await page.keyboard.insertText(" porch_");
  await page.keyboard.press("Control+Space");
  const key = rows
    .filter({ hasText: "porch_name" })
    .filter({ hasText: "secrets.yaml" })
    .first();
  await key.waitFor();
  assert.ok(!(await key.textContent()).includes(mixedSecret));
  await key.click();
  await error.waitFor({ state: "hidden" });
  const completed = lines.filter({ hasText: "!secret porch_name" }).first();
  await completed
    .locator("span")
    .filter({ hasText: "porch_name" })
    .last()
    .hover();
  const hover = page
    .locator(".monaco-hover:visible")
    .filter({ hasText: "Secret key" })
    .first();
  await hover.waitFor();
  assert.ok(!(await hover.textContent()).includes(mixedSecret));
  await page.keyboard.press("Escape");

  // Copy from inside the secret reference. Only the enclosing YAML keys
  // belong on the clipboard, even when the secret catalog is available.
  await completed.click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  const context = page.context();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: new URL(page.url()).origin,
  });
  try {
    await page.keyboard.press("F1");
    await picker.locator("input").first().fill(">Spook: Copy YAML Path");
    await picker
      .locator(".monaco-list-row:visible")
      .filter({ hasText: "Copy YAML Path" })
      .first()
      .click();
    await page.waitForFunction(
      async (expected) => (await navigator.clipboard.readText()) === expected,
      "data['input_boolean']['porch_light_away']['name']",
      { polling: 100 },
    );

    // The clipboard still contains the YAML path. Wait for a new report
    // and inspect it outside the browser so the credential stays in Node.
    await page.keyboard.press("F1");
    const input = picker.locator("input").first();
    await input.fill(">Spook: Connection Details");
    const choices = picker.locator(".monaco-list-row:visible");
    await choices.filter({ hasText: "Connection Details" }).first().click();
    const details = page
      .frameLocator("iframe.webview:visible")
      .frameLocator("iframe#active-frame");
    await details
      .getByRole("button", { name: "Copy Session Activity" })
      .press("Enter");
    // Inspect exactly the clipboard value observed when the copy completed.
    let report;
    await expect
      .poll(async () => {
        report = await page.evaluate(() => navigator.clipboard.readText());
        return report.startsWith("Pending requests · ");
      })
      .toBe(true);
    await page
      .locator(".tab.active")
      .filter({ hasText: "Connection Details" })
      .click();
    await page.keyboard.press("ControlOrMeta+w");
    assert.ok(report.includes("Recent requests · "));
    for (const value of [
      home.token,
      home.url,
      "Test Home",
      "porch_name",
      mixedSecret,
      "porch_light_away",
    ])
      assert.ok(
        !report.includes(value),
        "Private detail found in session activity",
      );
  } finally {
    await context.clearPermissions();
  }

  // A real subscription must complete while the adjacent package section
  // contains !secret. The Supervisor fixture rejects the value in any frame.
  await lines.filter({ hasText: "condition: time" }).first().click();
  await page
    .locator(
      ".editor-actions:visible [aria-label^='Stop Live Checks in File']:visible",
    )
    .first()
    .waitFor();
  async function liveCommand(title) {
    await page.keyboard.press("F1");
    await picker
      .locator("input")
      .first()
      .fill(">Spook: " + title);
    await picker
      .locator(".monaco-list-row:visible")
      .filter({ hasText: title })
      .first()
      .click();
  }
  // The snapshot may open before the first verdict arrives. Normal themes
  // show the result as a gutter icon, so inspect its keyboard equivalent.
  const verdict = picker.getByRole("option", {
    name: /Draft · Condition (passes|does not pass)/,
  });
  for (let attempt = 0; attempt < 5; attempt++) {
    await liveCommand("Show Live Checks");
    try {
      await verdict.waitFor({ timeout: 1000 });
      break;
    } catch (error) {
      if (error.name !== "TimeoutError" || attempt === 4) throw error;
      await page.keyboard.press("Escape");
      await picker.waitFor({ state: "hidden" });
    }
  }
  const evidence = await verdict.ariaSnapshot();
  assert.match(evidence, /Evaluated by Home Assistant/);
  assert.ok(!evidence.includes(mixedSecret));
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "hidden" });
  await liveCommand("Stop Live Checks in File");
  await toolbar.first().waitFor();
  console.log("Received a live condition result beside a secret reference");

  await lines.filter({ hasText: 'initial: "off"' }).first().click();
  await page.keyboard.press("End");
  for (const _ of '"off"') await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.type("o");
  await page.keyboard.press("Control+Space");
  await rows
    .filter({ hasText: "Home Assistant · initial" })
    .filter({ hasText: /^on/ })
    .first()
    .click();
  await lines.filter({ hasText: 'initial: "on"' }).first().waitFor();

  await page.keyboard.press("F1");
  await picker
    .locator("input")
    .first()
    .fill(">Spook: Format Home Assistant YAML");
  await picker
    .locator(".monaco-list-row:visible")
    .filter({ hasText: "Format Home Assistant YAML" })
    .first()
    .click();
  await lines
    .filter({ hasText: /name:\s!secret\sporch_name/ })
    .first()
    .waitFor();
  await page.keyboard.press("ControlOrMeta+s");
  await page
    .locator(".tab.active:not(.dirty)")
    .filter({ hasText: "porch.yaml" })
    .first()
    .waitFor();
  assert.equal(
    readFileSync(join(project, "packages/porch.yaml"), "utf8"),
    "input_boolean:\n  porch_light_away:\n    name: !secret porch_name\n" +
      select.replace('initial: "off"', 'initial: "on"') +
      script,
  );

  for (const name of [
    "porch.yaml",
    "compose.yaml",
    "unrelated.yaml",
    "porch-node.yaml",
  ]) {
    if (name !== "porch.yaml") await open(name);
    await lines
      .filter({
        hasText: {
          "compose.yaml": "services:",
          "porch.yaml": "input_boolean:",
          "unrelated.yaml": "notes:",
          "porch-node.yaml": "esphome:",
        }[name],
      })
      .first()
      .waitFor();
    await lines.first().click({ button: "right" });
    const menu = page.locator(".monaco-menu:visible");
    // Wait for a standard item so an absent Spook entry is not just a closed menu.
    await menu
      .locator(".action-label")
      .filter({ hasText: "Paste" })
      .first()
      .waitFor();
    assert.equal(
      await menu
        .locator(".action-label")
        .filter({ hasText: "Copy YAML Path" })
        .count(),
      name === "porch.yaml" ? 1 : 0,
      `Unexpected Copy YAML Path state for ${name}`,
    );
    await page.keyboard.press("Escape");
    if (name === "porch.yaml") continue;
    await toolbar.first().waitFor({ state: "hidden" });

    // Repeat the package's secret completion in an unsaved line. A word
    // suggestion or the final empty message confirms the widget settled.
    await lines.first().click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.insertText(
      "# porch_example\nx-example: !secret porch_",
    );
    await page.keyboard.press("Control+Space");
    await rows
      .or(
        page
          .locator(".suggest-widget:visible .message:visible")
          .filter({ hasText: /^No suggestions\.?$/i }),
      )
      .first()
      .waitFor();
    assert.equal(
      await key.count(),
      0,
      "Home Assistant secret suggested in " + name,
    );
    await page.keyboard.press("Escape");
    await page.keyboard.press("F1");
    await picker.locator("input").first().fill(">File: Revert File");
    await picker
      .locator(".monaco-list-row:visible")
      .filter({ hasText: "Revert File" })
      .first()
      .click();
    await page
      .locator(".tab.active:not(.dirty)")
      .filter({ hasText: name })
      .first()
      .waitFor();
  }

  console.log(
    "Verified package formatting, secret completion, toolbar and menu isolation across mixed YAML",
  );
}
