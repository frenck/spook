import assert from "node:assert/strict";

const entity = "input_number.hallway_lux";

async function setLux(home, value) {
  assert.match(home.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const response = await fetch(
    home.url + "/api/services/input_number/set_value",
    {
      method: "POST",
      headers: {
        Authorization: "Bearer " + home.token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ entity_id: entity, value }),
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    },
  );
  assert.ok(
    response.ok,
    "Could not set hallway illuminance (" + response.status + ")",
  );
}

export async function checkFindEntity(page, home) {
  const picker = page.locator(".quick-input-widget");
  const input = picker.locator("input").first();
  const rows = picker.locator(".monaco-list-row:visible");
  const title = picker.getByText("Find entity · Test Home", { exact: true });
  for (let attempt = 0; ; attempt++) {
    // Closing a webview can return focus to the workbench at any moment here,
    // which closes the picker. Start over then.
    const timeout = attempt === 2 ? undefined : 5000;
    try {
      await page.keyboard.press("F1");
      await input.fill(">Spook: Find Entity…", { timeout });
      await rows
        .and(page.locator(".focused"))
        .filter({ hasText: "Find Entity…" })
        .waitFor({ timeout });
      await page.keyboard.press("Enter");
      await title.waitFor({ timeout });
      break;
    } catch (error) {
      if (attempt === 2 || error.name !== "TimeoutError") throw error;
      await page.keyboard.press("Escape");
    }
  }
  await input.fill(entity);

  // The same filtered picker must follow live updates without another keystroke.
  const row = rows.filter({ hasText: entity });
  const initial = row.filter({ hasText: /\D12(?:\.0+)?\s*lx/ });
  await initial.waitFor();
  try {
    await setLux(home, 30);
    await row.filter({ hasText: /\D30(?:\.0+)?\s*lx/ }).waitFor();
  } finally {
    await setLux(home, 12);
  }
  await initial.waitFor();
  await input.fill(entity + " 12");
  await initial.waitFor();
  try {
    await setLux(home, 30);
    await row.waitFor({ state: "hidden" });
  } finally {
    await setLux(home, 12);
  }
  await initial.waitFor();
  assert.equal(await input.inputValue(), entity + " 12");
  console.log(
    "The live state filter hid and restored a matching entity without typing",
  );
  // Accept the latest query immediately, even while a large picker is busy.
  await input.fill("light.hallway");
  await input.fill(entity);
  await page.keyboard.press("Enter");
  await rows
    .filter({ hasText: "Copy entity ID" })
    .filter({ hasText: entity })
    .waitFor();
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "hidden" });
  console.log(
    "Watched hallway illuminance change in Find Entity and opened its inspector",
  );
  await page.keyboard.press("F1");
  await input.fill(">Spook: Search Home Assistant…");
  await rows.filter({ hasText: "Search Home Assistant…" }).first().click();
  await picker
    .getByText("Search Home Assistant · Test Home", { exact: true })
    .waitFor();
  await input.fill("hallway lamp");
  await page.keyboard.press("Enter");
  await picker.getByText("light.hallway", { exact: true }).waitFor();
  await page.keyboard.press("Enter");
  await rows
    .filter({ hasText: "Copy entity ID" })
    .filter({ hasText: "light.hallway" })
    .waitFor();
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "hidden" });
  console.log("Found light.hallway through the lamp synonym and inspected it");
}
