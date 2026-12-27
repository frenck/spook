import assert from "node:assert/strict";

import { expect } from "playwright/test";

import { arrowDownTo, focusSidebarViews, menuAction } from "../keyboard.mjs";
import { runCommand } from "../palette.mjs";

// The command palette takes the focus away from the view, and VS Code then hides
// the commands for the focused view. Shortcuts run them with the view focused.
export const layoutKeys = [
  { key: "ctrl+alt+f9", command: "workbench.action.moveFocusedView" },
  { key: "ctrl+alt+f10", command: "workbench.action.resetFocusedViewLocation" },
];

// Exercise the generated focus command in both containers. Moving the focused
// view avoids the other Watch entry owned by the built-in debugger.
export async function checkLayout(page) {
  const { keyboard } = page;
  const picker = page.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
  const sidebarTitle = page.locator(".sidebar .title-label");
  const header = page
    .locator(".sidebar .pane-header")
    .filter({ hasText: /^(?:Spook: )?Watch/ });
  const watch = header.and(page.locator(".pane:focus-within .pane-header"));

  async function pick(name) {
    await picker.locator("input").first().fill(name);
    await rows.first().filter({ hasText: name }).waitFor();
    await keyboard.press("Enter");
  }

  // The command category and the pane title follow the containing view.
  async function focus(container) {
    for (let attempt = 0; ; attempt++) {
      await runCommand(page, container + ": Focus on Watch View");
      await picker.waitFor({ state: "hidden" });
      await sidebarTitle.filter({ hasText: container }).waitFor();
      // The empty Watch tree can lose focus when replaced by its welcome
      // message during activation. Retry the same keyboard command.
      try {
        await watch.waitFor({ timeout: 1500 });
        return;
      } catch (error) {
        if (error.name !== "TimeoutError" || attempt === 2) throw error;
      }
    }
  }

  // The disposable profile starts with no watched entities. Let Studio
  // replace the loading tree before requesting a focus-dependent action.
  await runCommand(page, "Spook: Focus on Watch View");
  const welcome = page
    .locator(".sidebar .message:visible")
    .filter({ hasText: "Right-click an automation or script" });
  await welcome.waitFor();
  await focus("Spook");
  await keyboard.press("Control+Alt+F9");
  await pick("Explorer");
  await sidebarTitle.filter({ hasText: "Explorer" }).waitFor();
  await welcome.waitFor();
  await focus("Explorer");
  await keyboard.press("Control+Alt+F10");
  console.log("Moved the Watch view to Explorer and focused it by command");
  await sidebarTitle.filter({ hasText: "Spook" }).waitFor();
  await welcome.waitFor();
  await focus("Spook");
  console.log("Restored the Watch view to the Spook container");

  // Tab backwards past the view's toolbar to its header context menu.
  const focused = header.and(page.locator(":focus"));
  for (let i = 0; i < 5 && !(await focused.isVisible()); i++)
    await keyboard.press("Shift+Tab");
  await focused.waitFor();
  await keyboard.press("ContextMenu");
  const hide = page.getByRole("menuitem", {
    name: "Hide 'Watch'",
    exact: true,
  });
  await hide.waitFor();
  await keyboard.press("Home");
  await hide.and(page.locator(":focus")).waitFor();
  await keyboard.press("Enter");
  await header.waitFor({ state: "hidden" });

  await keyboard.press("ControlOrMeta+Shift+e");
  await sidebarTitle.filter({ hasText: "Explorer" }).waitFor();
  await runCommand(page, "Home Assistant: Focus on Devices and Entities View");
  await sidebarTitle.filter({ hasText: "Home Assistant" }).waitFor();
  await page
    .locator(".sidebar .pane-header:visible")
    .filter({ hasText: /^Devices and Entities/ })
    .waitFor();
  // Opening the palette can clear focusedView, particularly when an empty
  // tree switches to its welcome message. Wait for the pane before invoking.
  await runCommand(page, "Spook: Refresh Entities");
  await picker.waitFor({ state: "hidden" });
  await runCommand(page, "Home Assistant: Focus on Local Drafts View");
  await page
    .locator(".sidebar .pane-header:visible")
    .filter({ hasText: /^Local Drafts/ })
    .waitFor();
  await picker.waitFor({ state: "hidden" });
  await runCommand(page, "Spook: Refresh Local Drafts");
  await picker.waitFor({ state: "hidden" });

  // Focusing Home by command must move keyboard focus into its pane, not only show it.
  await runCommand(page, "Home Assistant: Focus on Devices and Entities View");
  await picker.waitFor({ state: "hidden" });
  await page
    .locator(".sidebar .pane:focus-within .pane-header")
    .filter({ hasText: /^Devices and Entities/ })
    .waitFor();

  assert.equal(await header.isVisible(), false);
  await focus("Spook");
  console.log(
    "Watch stayed hidden across sidebar changes until explicitly focused by keyboard",
  );

  await runCommand(page, "Home Assistant: Focus on Devices and Entities View");
  await picker.waitFor({ state: "hidden" });
  const home = page.getByRole("tree", {
    name: "Devices and Entities",
    exact: true,
  });
  const unassigned = home.getByRole("treeitem", { name: /^Not in an area,/ });
  await unassigned.waitFor();
  // The tree ignores keys until the focus from the command reaches it. Start at
  // the top: an earlier check can leave this folder open, with rows below it.
  const chosen = unassigned.and(page.locator(".focused"));
  await expect(async () => {
    await keyboard.press("Home");
    for (let step = 0; step < 10 && !(await chosen.count()); step++)
      await keyboard.press("ArrowDown");
    await chosen.waitFor({ timeout: 1000 });
  }).toPass({ timeout: 20000 });
  await keyboard.press("ArrowRight");
  await unassigned.and(page.locator('[aria-expanded="true"]')).waitFor();

  // Device groups precede the loose entities. Follow the spoken ID instead
  // of relying on the number of devices installed on the test home.
  const entity = /input_number\.hallway_lux/;
  const helper = home.getByRole("treeitem", { name: entity });
  await home.locator('[aria-level="2"]').first().waitFor();
  const selected = helper.and(page.locator(".focused"));
  await arrowDownTo(page, selected, 30);
  assert.equal(
    await home.getAttribute("aria-activedescendant"),
    await selected.getAttribute("id"),
  );

  await menuAction(page, "Watch or Stop Watching an Entity");
  await watch.waitFor();
  const tree = page.getByRole("tree", { name: "Watch", exact: true });
  const pin = tree.getByRole("treeitem", {
    name: /input_number\.hallway_lux, .*Watched/,
  });
  await pin.waitFor();
  await keyboard.press("Home");
  await pin.and(page.locator(".focused")).waitFor();
  // Dismissing a menu should return the screen reader to the same entity.
  await keyboard.press("Shift+F10");
  const remove = page.getByRole("menuitem", {
    name: "Remove from Watch",
    exact: true,
  });
  await remove.waitFor();
  await keyboard.press("Escape");
  await remove.waitFor({ state: "hidden" });
  await tree.and(page.locator(":focus")).waitFor();
  assert.equal(
    await tree.getAttribute("aria-activedescendant"),
    await pin.getAttribute("id"),
  );
  await menuAction(page, "Remove from Watch");
  await welcome.waitFor();
  console.log(
    "Used Shift+F10 to add and remove the selected entity in the restored Watch view",
  );
  await focusSidebarViews(page);
}
