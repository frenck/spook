export async function chooseFix(page, title) {
  const { keyboard } = page;
  const fixes = page.locator(".action-widget .monaco-list-row:visible");
  const choice = fixes.filter({ hasText: title }).first();
  // The menu lists the problems known when it opens. Spook checks a file again
  // after an edit, so on a slow machine it can open just too early.
  for (let attempt = 0; attempt < 5; attempt++) {
    await keyboard.press("ControlOrMeta+.");
    const found = await choice.waitFor({ timeout: 3000 }).then(
      () => true,
      () => false,
    );
    if (found) break;
    await keyboard.press("Escape");
  }
  await choice.waitFor();
  const focused = choice.and(page.locator(".focused"));
  for (let i = await fixes.count(); i > 0 && !(await focused.count()); i--)
    await keyboard.press("ArrowDown");
  await focused.waitFor();
  await keyboard.press("Enter");
}

export async function reviewFix(page, title, beforeApply) {
  const { keyboard } = page;
  await chooseFix(page, title);
  const preview = page.locator(".panel:visible");
  const tree = preview.getByRole("tree", { name: "Bulk Edit" });
  const firstFile = tree.locator('.monaco-list-row[data-index="0"]:visible');
  await firstFile.getByRole("checkbox", { checked: false }).waitFor();
  await beforeApply();
  await tree.and(page.locator(":focus")).waitFor();
  await keyboard.press("Home");
  await firstFile.and(page.locator(".focused")).waitFor();
  await keyboard.press("Space");
  await firstFile.getByRole("checkbox", { checked: true }).waitFor();
  // Older hosts include native checkboxes in the panel's tab order.
  const apply = preview
    .getByRole("button", { name: "Apply", exact: true })
    .and(page.locator(":focus"));
  for (let i = 0; i < 6 && !(await apply.count()); i++)
    await keyboard.press("Tab");
  await apply.waitFor();
  await keyboard.press("Enter");
  await tree.waitFor({ state: "hidden" });
}
