import assert from "node:assert/strict";
import { expect } from "playwright/test";
import { menuAction } from "../keyboard.mjs";
import { runCommand } from "../palette.mjs";

// Exercise the accessibility tree and keyboard path. No platform speech
// synthesizer is involved in this headless profile.
export async function checkAccessibleChecks(page) {
  const { keyboard } = page;
  const picker = page.locator(".quick-input-widget");
  const input = picker.locator("input").first();
  const first = picker.locator(".monaco-list-row:visible").first();
  async function pick(value, expected) {
    await input.fill(value);
    await first.filter({ hasText: expected }).waitFor();
    await keyboard.press("Enter");
  }
  async function command(name) {
    await runCommand(page, "Spook: " + name);
  }
  async function waitForActiveOption(option) {
    await page.waitForFunction(
      (row) =>
        row.id &&
        document.activeElement?.getAttribute("aria-activedescendant") ===
          row.id,
      await option.elementHandle(),
    );
  }
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: "Test Home" })
    .first()
    .waitFor();
  await page.locator(".monaco-workbench.hc-black").waitFor();
  await command("Open Automation");
  await pick("Hallway lighting", "Hallway lighting");
  await picker.waitFor({ state: "hidden" });

  // The high-contrast theme must expose a text verdict alongside the icon.
  const number = await page.waitForFunction(() => {
    const lines = [
      ...document.querySelectorAll(".monaco-editor.focused .view-line"),
    ];
    const index = lines.findIndex((line) =>
      line.textContent.includes("numeric_state"),
    );
    if (index < 0) return;
    if (
      [...lines[index].querySelectorAll("span")].some((span) =>
        getComputedStyle(span, "::after").content.includes("Condition passes"),
      )
    )
      return index + 1;
  });
  const line = await number.jsonValue();
  await number.dispose();
  assert.ok(line > 1);

  const option = picker.getByRole("option", {
    name: new RegExp(
      "Line " +
        line +
        " .*Condition passes .*Hallway illuminance currently reads 12(?:\\.0+)? lx",
    ),
  });
  const trigger = picker.getByRole("option", {
    name: /Line \d+ .*Trigger\b/,
  });
  // Verdicts and entity readings arrive independently. Reopen the snapshot
  // if the first verdict arrived before the current value.
  for (let attempt = 0; attempt < 5; attempt++) {
    await command("Show Live Checks");
    // Filtering alone always selects the first match. Verify arrow navigation
    // also moves the screen reader's active option from trigger to condition.
    await waitForActiveOption(trigger);
    await keyboard.press("ArrowDown");
    await waitForActiveOption(
      picker.getByRole("option", { name: /Condition passes/ }),
    );
    await input.fill("Condition passes");
    await first.filter({ hasText: "Condition passes" }).waitFor();
    if (await option.isVisible()) break;
    await keyboard.press("Escape");
    await picker.waitFor({ state: "hidden" });
  }
  await option.waitFor();
  await waitForActiveOption(option);
  // A keyboard user should get the same evidence without opening the hover.
  const evidence = await option.ariaSnapshot();
  assert.match(evidence, /Hallway lux must be below 20\./);
  assert.match(evidence, /Evaluated by Home Assistant\. No actions are run\./);
  await keyboard.press("Enter");
  await picker.waitFor({ state: "hidden" });
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: "Ln " + line + ", Col " })
    .first()
    .waitFor();
  await keyboard.press("ArrowLeft");
  await keyboard.press("ControlOrMeta+k");
  await keyboard.press("ControlOrMeta+i");
  // Check what the focused tooltip exposes to assistive technology, including
  // the evidence for the verdict and the distinction from running an action.
  const hover = page.getByRole("tooltip", { name: /Condition passes now/ });
  await hover.waitFor();
  await page.waitForFunction(
    (tooltip) => document.activeElement === tooltip,
    await hover.elementHandle(),
  );

  const spoken = await hover.ariaSnapshot();
  assert.match(spoken, /Hallway lux must be below 20\./);
  assert.match(spoken, /Hallway illuminance.*12(?:\.0+)? lx/);
  assert.match(spoken, /Evaluated by Home Assistant\. No actions are run\./);
  assert.match(spoken, /Inspect this in the accessible view/);
  // The hover can take the focus back right after it opens.
  const row = hover.locator(".hover-row:focus");
  await expect(async () => {
    if (!(await row.isVisible())) await keyboard.press("Tab");
    expect(await row.ariaSnapshot({ timeout: 500 })).toMatch(
      /Hallway illuminance/,
    );
  }).toPass({ timeout: 10000 });

  // Studio registers Accessible View providers after the workbench restores.
  // An early shortcut can leave the hover focused without opening the view.
  const accessibleView = page.locator(".accessible-view:visible");
  for (let attempt = 0; attempt < 15; attempt++) {
    if (await accessibleView.isVisible()) break;
    await hover.waitFor();
    await keyboard.press("Alt+F2");
    await accessibleView.waitFor({ timeout: 750 }).catch(() => {});
  }
  await accessibleView
    .getByRole("textbox", { name: /^Accessible View/ })
    .and(page.locator(":focus"))
    .waitFor();
  const content = accessibleView.locator(".view-line");
  await content.filter({ hasText: "No actions are run." }).first().waitFor();
  const rendered = (await content.allTextContents())
    .join(" ")
    .replace(/\s+/gu, " ");
  assert.match(rendered, /Condition passes now/);
  assert.match(rendered, /Hallway lux must be below 20\./);
  assert.match(rendered, /Hallway illuminance · 12(?:\.0+)? lx/);
  assert.match(rendered, /Evaluated by Home Assistant\. No actions are run\./);
  await keyboard.press("Escape");
  await accessibleView.waitFor({ state: "hidden" });
  await row.waitFor();
  console.log(
    "Read the verdict and sensor evidence in Accessible View and returned to the hover",
  );

  await keyboard.press("Escape");
  await hover.waitFor({ state: "hidden" });
  await page.locator(".monaco-editor.focused:visible").first().waitFor();
  // Editing a draft changes the status bar command into a publish action.
  await keyboard.press("End");
  await keyboard.press("Space");
  const save = page.getByRole("button", {
    name: /Save to Test Home.*Your edits are not in Test Home \(Studio Code Server\) yet.*Auto Save only keeps them as a draft/,
  });
  await save.waitFor();
  const tab = page.locator(".tab.active");
  await tab.and(page.locator(".dirty")).waitFor();
  await runCommand(page, "Home Assistant: Focus on Local Drafts View");
  await picker.waitFor({ state: "hidden" });
  const draft = page.getByRole("treeitem", {
    name: "Hallway lighting, automation.hallway_lighting, Unsaved changes, Automation",
    exact: true,
  });
  await draft.waitFor();
  await page
    .getByRole("tree", { name: "Local Drafts", exact: true })
    .and(page.locator(":focus"))
    .waitFor();
  await keyboard.press("Home");
  await keyboard.press("ArrowDown");
  await waitForActiveOption(draft);
  // Use the focused tree row to review the local edit without publishing it.
  await menuAction(page, "Compare with Saved");
  const comparison = tab.filter({ hasText: "Saved ↔ Draft" });
  await comparison.waitFor();
  await page.locator(".monaco-diff-editor:visible").waitFor();
  await keyboard.press("ControlOrMeta+w");
  await comparison.waitFor({ state: "hidden" });
  await page.locator(".monaco-editor.focused:visible").first().waitFor();
  await tab.and(page.locator(".dirty")).waitFor();
  await save.waitFor();
  await keyboard.press("ControlOrMeta+z");
  await tab.and(page.locator(".tab:not(.dirty)")).waitFor();
  await save.waitFor({ state: "hidden" });
  console.log(
    "Verified keyboard focus, high contrast and accessible live-check evidence",
  );
}
