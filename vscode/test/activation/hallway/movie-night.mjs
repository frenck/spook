import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { watchScript } from "./script-home.mjs";

export async function checkMovieNight(page, home) {
  const monitor = await watchScript(home);
  const picker = page.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
  const lines = page.locator(".monaco-editor .view-line:visible");
  const target = (id) => lines.filter({ hasText: "entity_id: " + id }).first();
  async function stored() {
    const response = await fetch(
      home.url + "/api/config/script/config/movie_night",
      {
        headers: { Authorization: "Bearer " + home.token },
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      },
    );
    assert.ok(response.ok);
    return response.json();
  }
  async function command(name, category = "Spook") {
    await page.keyboard.press("F1");
    await picker
      .locator("input")
      .first()
      .fill(">" + category + ": " + name);
    await rows.filter({ hasText: name }).first().click();
  }
  async function open(id) {
    await command("Open Script");
    await rows.filter({ hasText: "Movie night" }).first().click();
    await lines.filter({ hasText: "alias: Movie night" }).first().waitFor();
    await target(id).waitFor();
  }
  async function close() {
    await command("Close Editor", "View");
    await lines
      .filter({ hasText: "alias: Movie night" })
      .first()
      .waitFor({ state: "hidden" });
  }
  try {
    const before = await stored();
    assert.equal(before.sequence[0].target.entity_id, "light.hallway");
    await open("light.hallway");
    // Light actions have no response. Correct the draft before publishing
    // and verify the full saved object below, including the original data.
    await target("light.hallway").click();
    await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Shift+Home");
    await page.keyboard.insertText("    response_variable: unexpected");
    const assignment = lines
      .filter({ hasText: "response_variable: unexpected" })
      .first();
    await assignment.waitFor();
    await page
      .locator(".monaco-editor .squiggly-error:visible")
      .first()
      .waitFor();
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ControlOrMeta+.");
    await page
      .locator(".action-widget .monaco-list-row:visible")
      .filter({ hasText: "Remove unsupported response_variable" })
      .first()
      .click();
    await assignment.waitFor({ state: "hidden" });
    console.log("Removed an unsupported light response with Quick Fix");
    await target("light.hallway").click();
    await page.keyboard.press("End");
    for (const char of "hallway") await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.insertText("mo");
    await page.keyboard.press("Control+Space");
    const movie = page
      .locator(".suggest-widget .monaco-list-row:visible")
      .filter({ hasText: /light\.movie_room(?![a-z0-9_])/ })
      .first();
    await movie.waitFor();
    await movie.click();
    await target("light.movie_room").waitFor();
    assert.deepEqual(await stored(), before);
    await command("Save to Home Assistant");
    const expected = structuredClone(before);
    expected.sequence[0].target.entity_id = "light.movie_room";
    for (let i = 0; i < 60; i++) {
      const saved = await stored();
      if (saved.sequence[0].target.entity_id !== "light.hallway") break;
      await delay(200);
    }
    assert.deepEqual(await stored(), expected);
    await close();
    await open("light.movie_room");
    await close();
    await monitor.verify();
    console.log(
      "Completed, saved and reopened the Movie night light target without running the script or turning on a light",
    );
  } finally {
    monitor.close();
  }
}
