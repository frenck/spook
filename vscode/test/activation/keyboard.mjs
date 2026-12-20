export async function menuAction(page, name) {
  const { keyboard } = page;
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
