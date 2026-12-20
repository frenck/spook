// Exercise the generated focus command in both containers. Moving the focused
// view avoids the other Watch entry owned by the built-in debugger.
export async function checkLayout(page) {
  const { keyboard } = page;
  const picker = page.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
  const sidebarTitle = page.locator(".sidebar .title-label");
  const watch = page
    .locator(".sidebar .pane:focus-within .pane-header")
    .filter({ hasText: /^(?:Spook: )?Watch/ });

  async function pick(name, command = false) {
    if (command) await keyboard.press("F1");
    await picker
      .locator("input")
      .first()
      .fill((command ? ">" : "") + name);
    await rows.first().filter({ hasText: name }).waitFor();
    await keyboard.press("Enter");
  }

  // The command category and the pane title follow the containing view.
  async function focus(container) {
    await pick(container + ": Focus on Watch View", true);
    await sidebarTitle.filter({ hasText: container }).waitFor();
    await watch.waitFor();
  }

  await focus("Spook");
  await pick("View: Move Focused View", true);
  await pick("Explorer");
  await sidebarTitle.filter({ hasText: "Explorer" }).waitFor();
  await focus("Explorer");
  console.log("Moved the Watch view to Explorer and focused it by command");

  await pick("View: Reset Focused View Location", true);
  await sidebarTitle.filter({ hasText: "Spook" }).waitFor();
  await focus("Spook");
  console.log("Restored the Watch view to the Spook container");
}
