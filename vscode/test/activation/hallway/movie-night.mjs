import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { chooseFix, reviewFix } from "../review.mjs";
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
    // Review a single file by keyboard without selecting it for replacement.
    const input = picker.locator("input").first();
    await target("light.hallway").click();
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowLeft");
    await command("Replace Target Across Files");
    await rows.filter({ hasText: "light.hallway →" }).first().waitFor();
    await input.fill("light.movie_room");
    await rows
      .filter({ hasText: "light.hallway → light.movie_room" })
      .waitFor();
    await input.press("Enter");
    await rows.filter({ hasText: "Movie night" }).first().waitFor();
    await input.fill("Movie night");
    await page.keyboard.press("ArrowDown");
    const highlighted = rows
      .and(page.locator(".focused"))
      .filter({ hasText: "Movie night" });
    await highlighted.waitFor();
    await page.keyboard.press("Enter");
    const diff = page.locator(".monaco-diff-editor:visible");
    await diff
      .locator(".view-line")
      .filter({ hasText: "light.movie_room" })
      .first()
      .waitFor();
    const back = page.getByRole("button", {
      name: "Back to Review",
      exact: true,
    });
    await picker.waitFor({ state: "hidden" });
    await back.press("Enter");
    await input.and(page.locator(":focus")).waitFor();
    await highlighted.waitFor();
    assert.equal(await input.inputValue(), "Movie night");
    await page.keyboard.press("Escape");
    await picker.waitFor({ state: "hidden" });
    await command("Close Editor", "View");
    await diff.waitFor({ state: "hidden" });
    await target("light.hallway").waitFor();
    await page.locator(".tab.active:not(.dirty)").first().waitFor();
    assert.deepEqual(await stored(), before);
    console.log(
      "Previewed a cross-file replacement by keyboard and cancelled without edits",
    );
    const originalLines = await lines.allTextContents();
    await lines.filter({ hasText: "sequence:" }).first().click();
    await page.keyboard.press("End");
    await page.keyboard.insertText("\n  ");
    await command("Insert for Target…");
    await picker
      .getByText("Choose a target for the action", { exact: true })
      .waitFor();
    await picker.locator("input").first().fill("light.hallway");
    await rows.filter({ hasText: "light.hallway" }).first().click();
    // The operation list is virtualized. Filter before locating the row.
    await picker
      .getByText(/^Insert action for /)
      .first()
      .waitFor();
    await picker.locator("input").first().fill("light.turn_off");
    await rows
      .filter({ hasText: /light\.turn_off(?![a-z0-9_])/ })
      .first()
      .click();
    const inserted = lines.filter({ hasText: /light\.turn_off$/ }).first();
    await inserted.waitFor();
    await target(JSON.stringify("light.hallway")).waitFor();
    await page.keyboard.press("ControlOrMeta+z");
    await inserted.waitFor({ state: "hidden" });
    // Auto-indentation and typing can have separate undo stops. The dirty
    // dot can clear while part of the inserted text is still visible.
    async function undoTyping() {
      for (let i = 0; i < 9; i++) {
        const current = await lines.allTextContents();
        if (
          current.length === originalLines.length &&
          current.every((line, index) => line === originalLines[index])
        )
          return;
        await page.keyboard.press("ControlOrMeta+z");
        await delay(200);
      }
      assert.deepEqual(await lines.allTextContents(), originalLines);
    }
    await undoTyping();
    await page.locator(".tab.active:not(.dirty)").first().waitFor();
    await target("light.hallway").waitFor();
    assert.deepEqual(await stored(), before);
    console.log("Inserted and undid a targeted light action without saving");

    // A response-only action needs a variable. Preview the insertion without
    // running the action or writing anything back to the home.
    await lines.filter({ hasText: "sequence:" }).first().click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(
      "\n  - action: persistent_notification.list",
    );
    const call = lines
      .filter({ hasText: "persistent_notification.list" })
      .first();
    const result = lines
      .filter({ hasText: "response_variable: result" })
      .first();
    await call.waitFor();
    await page
      .locator(".monaco-editor .squiggly-error:visible")
      .first()
      .waitFor();
    await page.keyboard.press("ArrowLeft");
    await reviewFix(
      page,
      "Review addition of required response_variable",
      async () => {
        await call.waitFor();
        assert.deepEqual(await stored(), before);
      },
    );
    await result.waitFor();
    assert.deepEqual(await stored(), before);
    await result.click();
    await page.keyboard.press("ControlOrMeta+z");
    await result.waitFor({ state: "hidden" });
    await call.waitFor();
    await undoTyping();
    await call.waitFor({ state: "hidden" });
    // The previous error can outlive the line that triggered it.
    await page
      .locator(".monaco-editor .squiggly-error:visible")
      .first()
      .waitFor({ state: "hidden" });
    assert.deepEqual(await stored(), before);
    console.log(
      "Reviewed and undid a required response variable without saving",
    );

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
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.press("ControlOrMeta+i");
    await page
      .locator(".monaco-hover:visible")
      .filter({ hasText: "action.response_unsupported" })
      .first()
      .waitFor();
    await page.keyboard.press("Escape");
    await chooseFix(page, "Remove unsupported response_variable");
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
