import assert from "node:assert/strict";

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

  async function pick(name, command = false, timeout) {
    if (command) await keyboard.press("F1");
    await picker
      .locator("input")
      .first()
      .fill((command ? ">" : "") + name);
    await rows.first().filter({ hasText: name }).waitFor({ timeout });
    await keyboard.press("Enter");
  }

  // The command category and the pane title follow the containing view.
  async function focus(container) {
    for (let attempt = 0; ; attempt++) {
      await pick(container + ": Focus on Watch View", true);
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

  // A tree refresh can clear focusedView while the palette opens. Retry
  // only if the command has not yet been selected.
  async function focusedCommand(container, name) {
    await focus(container);
    try {
      await pick(name, true, 1500);
    } catch (error) {
      if (error.name !== "TimeoutError") throw error;
      await keyboard.press("Escape");
      await picker.waitFor({ state: "hidden" });
      await focus(container);
      await pick(name, true);
    }
  }

  // The disposable profile starts with no watched entities. Let Studio
  // replace the loading tree before requesting a focus-dependent action.
  await pick("Spook: Focus on Watch View", true);
  const welcome = page
    .locator(".sidebar .message:visible")
    .filter({ hasText: "Right-click an automation or script" });
  await welcome.waitFor();
  await focusedCommand("Spook", "View: Move Focused View");
  await pick("Explorer");
  await sidebarTitle.filter({ hasText: "Explorer" }).waitFor();
  await welcome.waitFor();
  await focusedCommand("Explorer", "View: Reset Focused View Location");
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
  await pick("Spook: Focus on Home View", true);
  await sidebarTitle.filter({ hasText: "Spook" }).waitFor();
  await page
    .locator(".sidebar .pane-header:visible")
    .filter({ hasText: /^Home/ })
    .waitFor();
  // Opening the palette can clear focusedView, particularly when an empty
  // tree switches to its welcome message. Wait for the pane before invoking.
  await pick("Spook: Refresh Entities", true);
  await picker.waitFor({ state: "hidden" });
  await pick("Spook: Focus on Local Drafts View", true);
  await page
    .locator(".sidebar .pane-header:visible")
    .filter({ hasText: /^Local Drafts/ })
    .waitFor();
  await picker.waitFor({ state: "hidden" });
  await pick("Spook: Refresh Local Drafts", true);
  await picker.waitFor({ state: "hidden" });

  // Focusing Home by command must move keyboard focus into its pane, not only show it.
  await pick("Spook: Focus on Home View", true);
  await picker.waitFor({ state: "hidden" });
  await page
    .locator(".sidebar .pane:focus-within .pane-header")
    .filter({ hasText: /^Home/ })
    .waitFor();

  assert.equal(await header.isVisible(), false);
  await focus("Spook");
  console.log(
    "Watch stayed hidden across sidebar changes until explicitly focused by keyboard",
  );

  await pick("Spook: Focus on Home View", true);
  await picker.waitFor({ state: "hidden" });
  const home = page.getByRole("tree", { name: "Home", exact: true });
  const unassigned = home.getByRole("treeitem", { name: /^Unassigned,/ });
  await unassigned.waitFor();
  await keyboard.press("End");
  await unassigned.and(page.locator(".focused")).waitFor();
  await keyboard.press("ArrowRight");
  await unassigned.and(page.locator('[aria-expanded="true"]')).waitFor();

  // Device groups precede the loose entities. Follow the spoken ID instead
  // of relying on the number of devices installed on the test home.
  const entity = /input_number\.hallway_lux/;
  const helper = home.getByRole("treeitem", { name: entity });
  await home.locator('[aria-level="2"]').first().waitFor();
  const selected = helper.and(page.locator(".focused"));
  for (let i = 0; i < 30 && !(await selected.isVisible()); i++)
    await keyboard.press("ArrowDown");
  await selected.waitFor();
  assert.equal(
    await home.getAttribute("aria-activedescendant"),
    await selected.getAttribute("id"),
  );

  async function menuAction(name) {
    await keyboard.press("Shift+F10");
    const action = page.getByRole("menuitem", { name, exact: true });
    await action.waitFor();
    await keyboard.press("Home");
    const active = action.and(page.locator(":focus"));
    for (let i = 0; i < 12 && !(await active.isVisible()); i++)
      await keyboard.press("ArrowDown");
    await active.waitFor();
    await keyboard.press("Enter");
    await action.waitFor({ state: "hidden" });
  }

  await menuAction("Toggle Entity Watch");
  await watch.waitFor();
  const pin = page
    .getByRole("tree", { name: "Watch", exact: true })
    .getByRole("treeitem", { name: /input_number\.hallway_lux, .*Watched/ });
  await pin.waitFor();
  await keyboard.press("Home");
  await pin.and(page.locator(".focused")).waitFor();
  await menuAction("Remove from Watch");
  await welcome.waitFor();
  console.log(
    "Used Shift+F10 to add and remove the selected entity in the restored Watch view",
  );
}
