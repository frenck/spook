import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Only the package file belongs to Home Assistant. The others use the same
// YAML language, so Spook must leave them alone in the editor menu.
const value = "example-only-value-472641";
export function installMixed(project) {
  writeFileSync(join(project, "secrets.yaml"), "porch_name: " + value + "\n");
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
    "input_boolean:\n  porch_light_away:\n    name:   !secret porch_\n",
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

export async function checkMixed(page, project) {
  const picker = page.locator(".quick-input-widget");
  const lines = page.locator(".monaco-editor .view-line:visible");

  async function open(name) {
    await page.keyboard.press("ControlOrMeta+p");
    await picker.locator("input").first().fill(name);
    await picker
      .locator(".monaco-list-row:visible")
      .filter({ hasText: name })
      .first()
      .click();
  }

  await open("porch.yaml");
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
  await page.keyboard.press("Control+Space");
  const key = rows
    .filter({ hasText: "porch_name" })
    .filter({ hasText: "secrets.yaml" })
    .first();
  await key.waitFor();
  assert.ok(!(await key.textContent()).includes(value));
  await key.click();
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
  assert.ok(!(await hover.textContent()).includes(value));
  await page.keyboard.press("Escape");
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
    "input_boolean:\n  porch_light_away:\n    name: !secret porch_name\n",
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
  }

  console.log(
    "Formatted and saved a package with a secret key and checked unrelated YAML menus",
  );
}
