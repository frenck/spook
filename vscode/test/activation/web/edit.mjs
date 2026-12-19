import { createCategory, verifyCategory } from "./home/categories.mjs";
import { checkSchedules } from "./home/schedules.mjs";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { assistant } from "./home/assistant.mjs";
import { workbench } from "./workbench.mjs";

await workbench(assistant, async ({ home, page, command, status, picker }) => {
  await checkSchedules(home);
  const folders = [];
  for (const kind of ["Automation", "Script"]) {
    const scope = kind.toLowerCase();
    const name = kind + " examples";
    folders.push({
      kind,
      scope,
      name,
      id: await createCategory(home, scope, name),
    });
  }
  await command("Connect to Home Assistant");
  await page.getByPlaceholder("https://home.example.com").fill(home.url);
  const [login] = await Promise.all([
    page.context().waitForEvent("page", { timeout: 30000 }),
    page.keyboard.press("Enter"),
  ]);
  login.setDefaultTimeout(12000);
  await login.waitForURL(home.url + "/auth/authorize**");
  await login.locator("input[type=password]").fill(home.password);
  await login.locator("input[type=text]").first().fill(home.username);
  await login.locator("input[type=password]").press("Enter");
  await status("Test Home");
  function responseFor(path) {
    return page.context().waitForEvent("response", {
      timeout: 30000,
      predicate: (response) =>
        response.url() === home.url + path &&
        response.request().method() === "POST" &&
        response.ok(),
    });
  }
  await Promise.all([
    responseFor("/auth/token"),
    command("Reconnect to Home Assistant"),
  ]);
  await status("Test Home");
  for (const kind of ["Automation", "Script", "Dashboard"]) {
    console.log("Testing managed " + kind.toLowerCase());
    assert.equal(await home.read(kind), "Original");
    async function open() {
      await command("Open " + kind);
      await picker
        .locator(".monaco-list-row")
        .filter({ hasText: "Browser smoke" })
        .first()
        .click();
    }
    await open();
    const line = page.locator(".monaco-editor .view-line:visible");
    if (kind === "Automation") {
      const hover = page.locator(".monaco-hover:visible");
      // VS Code draws after-text using a CSS pseudo-element.
      await page.waitForFunction(() =>
        [...document.querySelectorAll(".monaco-editor .view-line span")].some(
          (element) =>
            /Listening|Triggered at/.test(
              getComputedStyle(element, "::after").content,
            ),
        ),
      );
      await line
        .filter({ hasText: "minutes:" })
        .first()
        .locator("span")
        .getByText(/^minutes:?$/)
        .first()
        .hover();
      await hover
        .filter({ hasText: "Fires every 15 minutes." })
        .first()
        .waitFor();
      await page.keyboard.press("Escape");
      await line
        .filter({ hasText: "after:" })
        .first()
        .locator("span")
        .getByText(/^after:?$/)
        .first()
        .hover();
      await hover
        .filter({
          hasText:
            "Local time must be at or after 21:30:00 or before 07:30:00.",
        })
        .first()
        .waitFor();
      await page.keyboard.press("Escape");
      console.log("Verified live trigger and condition schedule hovers");
    }
    if (kind === "Script") {
      async function expectSuggestion(expression, suffix, expected) {
        await line.filter({ hasText: expression }).first().click();
        await page.keyboard.press("End");
        for (const char of suffix) await page.keyboard.press("ArrowLeft");
        await page.keyboard.press("Control+Space");
        await page
          .locator(".suggest-widget .monaco-list-row:visible")
          .filter({ hasText: expected })
          .first()
          .waitFor();
        await page.keyboard.press("Escape");
      }
      await expectSuggestion(
        "states.automation.browser_smoke.state",
        'state }}"',
        "last_changed",
      );
      await expectSuggestion("integration_entities(", `') }}"`, "spook");
      await expectSuggestion(
        "states('automation.",
        `browser_smoke') }}"`,
        "automation.browser_smoke",
      );
    }
    await line.filter({ hasText: "Original" }).first().click();
    await page.keyboard.press("End");
    for (let i = 0; i < "Original".length; i++)
      await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.insertText("Updated");
    await line.filter({ hasText: "Updated" }).first().waitFor();
    if (kind === "Automation") {
      await command("Show Local Drafts");
      const draft = page
        .locator(".monaco-list-row:visible")
        .filter({ hasText: "Unsaved changes" })
        .filter({ hasText: "Browser smoke" })
        .first();
      await draft.waitFor({ timeout: 10000 });
      assert.equal(await home.read(kind), "Original");
      await draft.click();
      await line.filter({ hasText: "Updated" }).first().click();
      console.log("Local Drafts revealed the unpublished automation");
    }
    if (kind === "Script") {
      const row = page
        .locator(".monaco-list-row:visible")
        .filter({ hasText: "Browser smoke" })
        .filter({ hasText: "Unsaved changes" })
        .first();
      await command("Check Local Drafts Against Home Assistant");
      await row
        .filter({ hasText: "Original unchanged" })
        .waitFor({ timeout: 10000 });
      await home.changeDescription(kind, "From Home Assistant");
      await row
        .filter({ hasText: "Changed in Home Assistant" })
        .waitFor({ timeout: 12000 });
      await line.filter({ hasText: "Updated" }).first().click();
      await command("Resolve Changes…");
      await picker
        .locator(".monaco-list-row")
        .filter({ hasText: "Keep Draft" })
        .first()
        .click();
      await status("Apply to Draft");
      await command("Apply to Draft");
      await line.filter({ hasText: "Updated" }).first().waitFor();
      await row
        .filter({ hasText: "Changed in Home Assistant" })
        .waitFor({ state: "hidden", timeout: 10000 });
      assert.equal(await home.read(kind), "From Home Assistant");
      await line.filter({ hasText: "Updated" }).first().click();
      console.log("Reviewed conflicting script edits without publishing");
    }
    await page.keyboard.press("ControlOrMeta+s");
    for (let i = 0; i < 60 && (await home.read(kind)) !== "Updated"; i++)
      await delay(200);
    assert.equal(await home.read(kind), "Updated");
    await command("View: Close Editor", "");
    const changed = line.filter({ hasText: "Updated" }).first();
    await changed.waitFor({ state: "hidden" });
    await open();
    await changed.waitFor();
    if (kind === "Automation") {
      await command("Pin Home File");
      await command("Show Home in Explorer");
      await page
        .locator(".monaco-list-row:visible")
        .filter({ hasText: /^Pinned/ })
        .first()
        .waitFor();
      await changed.click();
      await changed.click();
      await page.keyboard.press("End");
      await page.keyboard.insertText(" # Local comment");
      await page.waitForFunction(
        () =>
          Array.from(
            document.querySelectorAll(".monaco-editor .view-line span"),
          ).some((span) =>
            getComputedStyle(span, "::after").content.includes(
              "Home Assistant discards",
            ),
          ),
        undefined,
        { timeout: 8000 },
      );
      await page.keyboard.press("ControlOrMeta+z");
      await line
        .filter({ hasText: "Local comment" })
        .first()
        .waitFor({ state: "hidden" });
    }

    await command("View: Close Editor", "");
    await changed.waitFor({ state: "hidden" });
  }
  await Promise.all([
    responseFor("/auth/token"),
    command("Reconnect to Home Assistant"),
  ]);
  await status("Test Home");
  await command("Open Automation");
  const matches = picker
    .locator(".monaco-list-row")
    .filter({ hasText: "Browser smoke" });
  await matches.filter({ hasText: "Pinned" }).first().waitFor();
  assert.equal(await matches.count(), 1);
  await page.keyboard.press("Escape");
  await command("Show Home in Explorer");
  const homeRows = page.locator(".monaco-list-row:visible");
  const pinned = homeRows.filter({ hasText: /^Pinned/ }).first();
  await pinned.waitFor();
  const shortcut = homeRows.filter({ hasText: "Browser smoke" }).first();
  await shortcut.click();
  await page
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: "Updated" })
    .first()
    .waitFor();
  await shortcut.click({ button: "right" });
  await page
    .locator(".monaco-menu:visible")
    .getByText("Unpin Home File", { exact: true })
    .first()
    .hover();
  await page.keyboard.press("Enter");
  await pinned.waitFor({ state: "hidden" });
  await command("View: Close Editor", "");
  console.log("Verified pinned file, picker and Explorer after reconnect");
  for (const { kind, scope, name, id } of folders) {
    console.log("Testing Explorer creation in " + name);
    const rows = page.locator(".monaco-list-row:visible");
    const root = rows.filter({ hasText: new RegExp("^" + kind + "s") }).first();
    await root.waitFor();
    if ((await root.getAttribute("aria-expanded")) !== "true")
      await root.locator(".monaco-tl-twistie").click();
    await rows.filter({ hasText: name }).first().click({ button: "right" });
    const menu = page.locator(".monaco-menu:visible");
    await menu
      .getByText("New " + kind + " from Blueprint…", { exact: true })
      .first()
      .waitFor();
    assert.equal(await menu.getByText(/New Folder/).count(), 0);
    await menu
      .getByText("New " + kind + "…", { exact: true })
      .first()
      .hover();
    await page.keyboard.press("Enter");
    const lines = page.locator(".monaco-editor .view-line:visible");
    await lines
      .filter({ hasText: "New " + scope })
      .first()
      .waitFor();
    const alias = "Categorized " + scope;
    await page.keyboard.insertText(alias);
    await lines.filter({ hasText: alias }).first().waitFor();
    await page.keyboard.press("ControlOrMeta+s");
    await verifyCategory(home, scope, alias, id);
    await command("View: Close Editor", "");
  }
  await command("Open Automation");
  await matches.first().click();
  const lines = page.locator(".monaco-editor .view-line:visible");
  await lines.filter({ hasText: "Updated" }).first().click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" locally");
  const edit = lines.filter({ hasText: "Updated locally" }).first();
  await edit.waitFor();
  await home.removeAutomation();
  await status("No longer editable");
  await edit.waitFor();
  await page
    .locator(".statusbar-item")
    .filter({ hasText: "No longer editable" })
    .first()
    .click();
  await status("Save to create automation");
  await lines.filter({ hasText: "Browser smoke copy" }).first().waitFor();
  await lines.filter({ hasText: "initial_state: false" }).first().waitFor();
  await edit.waitFor();
  await assert.rejects(home.read("Automation"), /404/);
  console.log("Verified local copy after external deletion");
  await command("Sign Out");
  await Promise.all([
    responseFor("/auth/revoke"),
    picker
      .locator(".monaco-list-row")
      .filter({ hasText: home.url })
      .first()
      .click(),
  ]);
  await status("Spook: Disconnected");
  console.log(
    "Spook web Home Assistant login, edit, save, reopen and sign-out passed",
  );
});
