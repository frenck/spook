import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renameEntity } from "../web/home/categories.mjs";

const filename = "rename_check.yaml";
const original = "script.trace_example";
const replacement = "script.relocated";
const target = (id) => "entity_id: " + id;
const quoted = (id) => `entity_id: '${id}'`;
const template = (id) => `previous: "{{ states('${id}') }}"`;

export async function seedRename(home, project) {
  mkdirSync(join(project, "scripts"), { recursive: true });
  writeFileSync(
    join(project, "scripts", filename),
    `alias: Rename check
sequence:
  - action: script.turn_on
    target:
      ${target(original)}
  - variables:
      ${template(original)}
  - action: script.turn_off
    target:
      ${quoted(original)}
  - action: ${original} # ${original}
`,
    { flag: "wx" },
  );
  // The editor must discover this from history without seeing a rename event.
  await renameEntity(home, original, replacement);
}

export async function restoreRename(home) {
  await renameEntity(home, replacement, original);
}

export async function checkRename(page) {
  const { keyboard } = page;
  const picker = page.locator(".quick-input-widget");
  await keyboard.press("ControlOrMeta+p");
  await picker.locator("input").first().fill(filename);
  await picker
    .locator(".monaco-list-row.focused:visible")
    .filter({ hasText: filename })
    .waitFor();
  await keyboard.press("Enter");
  const clean = page
    .locator(".tab.active:not(.dirty)")
    .filter({ hasText: filename });
  await clean.waitFor();
  const line = (hasText) =>
    page.locator(".monaco-editor .view-line:visible").filter({ hasText });
  const unchanged = async () => {
    await clean.waitFor();
    for (const format of [target, template, quoted])
      await line(format(original)).waitFor();
    await line(`action: ${original} # ${original}`).waitFor();
  };
  const actions = page.locator(".action-widget .monaco-list-row:visible");
  const preview = page.locator(".panel:visible");
  const accept = preview
    .locator('[role="checkbox"][aria-checked=false]:visible')
    .first();
  async function openFixes(row, format) {
    await unchanged();
    // Both YAML literals and the Jinja reference are checked after undo.
    await page
      .locator(".monaco-editor .squiggly-warning:visible")
      .nth(2)
      .waitFor();
    await line(format(original)).first().click();
    await keyboard.press("End");
    const text = "      " + format(original);
    const last = text.indexOf(original) + original.length - 1;
    for (let i = last; i < text.length; i++) await keyboard.press("ArrowLeft");
    await page
      .locator(".statusbar-item:visible")
      .filter({ hasText: "Ln " + row + ", Col " + (last + 1) })
      .first()
      .waitFor();
    await keyboard.press("ControlOrMeta+.");
  }
  // CI once got a menu without this fix, probably while home data was being
  // refreshed. Open it again like a person would, and log what was there.
  async function pickFix(row, format, hasText) {
    const fix = actions.filter({ hasText }).first();
    for (let attempt = 1; ; attempt++) {
      await openFixes(row, format);
      try {
        await fix.waitFor({ timeout: 7_000 });
        break;
      } catch (error) {
        const shown = await actions.allTextContents();
        console.log(`No “${hasText}” in the menu, only:`, shown);
        if (attempt === 3) throw error;
        await keyboard.press("Escape");
      }
    }
    await fix.click();
  }
  for (const [row, format, other] of [
    [5, target, template],
    [7, template, target],
  ]) {
    if (format === template) {
      await pickFix(
        row,
        format,
        "Review replacing " + original + " with " + replacement,
      );
      await accept.waitFor();
      await clean.waitFor();
      await line(format(original)).waitFor();
      await accept.click();
      await preview.getByText("Apply", { exact: true }).first().click();
    } else {
      await pickFix(row, format, "Use " + replacement);
    }
    await line(format(replacement)).waitFor();
    await line(other(original)).waitFor();
    await line(quoted(original)).waitFor();
    await keyboard.press("ControlOrMeta+z");
    await line(format(original)).waitFor();
    await clean.waitFor();
  }
  // Dismissing a bulk review must leave the file clean. Reopen it and
  // apply to verify exactly which literals the preview offered to change.
  for (const apply of [false, true]) {
    await pickFix(
      5,
      target,
      `Review replacing all 2 occurrences of ${original}`,
    );
    await picker
      .locator(".monaco-list-row:visible")
      .filter({ hasText: `${original} → ${replacement}` })
      .click();
    await accept.waitFor();
    await unchanged();
    await accept.click();
    if (!apply) {
      const discard = preview.getByText(/^(Discard|Cancel)$/).first();
      await discard.click();
      await discard.waitFor({ state: "hidden" });
    } else {
      await preview.getByText("Apply", { exact: true }).first().click();
      await line(target(replacement)).waitFor();
      await line(quoted(replacement)).waitFor();
      await line(template(original)).waitFor();
      await line(`action: ${original} # ${original}`).waitFor();
      await keyboard.press("ControlOrMeta+z");
    }
    await unchanged();
  }
  await keyboard.press("ControlOrMeta+w");
  await clean.waitFor({ state: "hidden" });
  console.log(
    "Verified direct and reviewed renames, bulk cancellation and undo",
  );
}
