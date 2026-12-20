import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const filename = "outline-cards.yaml";

export function installDashboardOutline(project) {
  const configuration = join(project, "configuration.yaml");
  const text = readFileSync(configuration, "utf8");
  const anchor = "    rooms-board:\n";
  assert.ok(text.includes(anchor));
  writeFileSync(
    configuration,
    text.replace(
      anchor,
      `    outline-board:
      mode: yaml
      title: Outline
      filename: ${filename}
` + anchor,
    ),
  );
  writeFileSync(
    join(project, filename),
    `views:
  - title: Messages
    cards:
      - type: markdown
        title: Note
        content: First
      - type: markdown
        title: Note
        content: Second
`,
  );
}

export async function checkDashboardOutline(page) {
  const { keyboard } = page;
  const picker = page.locator(".quick-input-widget");
  async function pick(query, label) {
    await picker.locator("input").first().fill(query);
    await picker
      .locator(".monaco-list-row:visible")
      .first()
      .filter({ hasText: label })
      .waitFor();
    await keyboard.press("Enter");
    await picker.waitFor({ state: "hidden" });
  }
  await keyboard.press("ControlOrMeta+p");
  await pick(filename, filename);
  const tab = page.locator(".tab.active").filter({ hasText: filename });
  await tab.waitFor();

  const tree = page.getByRole("tree", { name: "In This Document" });
  const card = (index) =>
    tree.getByRole("treeitem", {
      name: `Note, Card · markdown · ${index} of 2`,
      exact: true,
    });
  // Enter on the same visible title must select a different YAML scalar.
  for (const [index, line] of [
    [1, 5],
    [2, 8],
  ]) {
    await keyboard.press("F1");
    await pick(">Spook: Show Document Outline", "Show Document Outline");
    await card(1).waitFor();
    await card(2).waitFor();
    // Initial population replaces the welcome message and can move focus.
    const focused = tree.and(page.locator(":focus"));
    if (!(await focused.count())) {
      await keyboard.press("F1");
      await pick(">Spook: Show Document Outline", "Show Document Outline");
    }
    await focused.waitFor();
    await keyboard.press("Home");
    for (let step = 0; step < index; step++) await keyboard.press("ArrowDown");
    await card(index).and(page.locator(".focused")).waitFor();
    await keyboard.press("Enter");
    await page.locator(".monaco-editor.focused:visible").first().waitFor();
    await page
      .locator(".statusbar-item:visible")
      .filter({ hasText: `Ln ${line}, Col 20 (4 selected)` })
      .first()
      .waitFor();
  }
  await keyboard.press("ControlOrMeta+w");
  await tab.waitFor({ state: "hidden" });
  console.log(
    "Navigated repeated dashboard cards by their announced positions",
  );
}
