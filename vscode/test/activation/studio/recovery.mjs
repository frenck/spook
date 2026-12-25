import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { expect } from "playwright/test";

import { runCommand } from "../palette.mjs";
import { assistant, availablePort } from "../web/home/assistant.mjs";

function controls(page) {
  const picker = page.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
  const line = (hasText) =>
    page
      .locator(".monaco-editor .view-line:visible")
      .filter({ hasText })
      .first();
  const status = (hasText) =>
    page.locator(".statusbar-item:visible").filter({ hasText }).first();
  const command = async (name, category = "Spook") => {
    await runCommand(page, category + ": " + name);
  };
  return { rows, line, status, command };
}

export async function checkRestart(run, browser, home, journal) {
  const port = await availablePort();
  const context = await browser.newContext();
  const launch = (check, folder) => run(context, check, folder, port);
  try {
    const original = await home.read("Automation");
    const edited = original + " pending permission";
    const remote = "Another editor changed this";
    const events = () => readFileSync(journal, "utf8").trim().split("\n");
    await launch(async (page) => {
      const { rows, line, status, command } = controls(page);
      await status("Test Home").waitFor();
      await command("Open Automation");
      await rows.filter({ hasText: "Browser smoke" }).first().click();
      await line(original).click();
      await page.keyboard.press("End");
      await page.keyboard.insertText(" pending permission");
      await line(edited).waitFor();
      await status("Save to Test Home").waitFor();
      writeFileSync(journal, "deny\n", { flag: "wx" });
      try {
        await page.keyboard.press("ControlOrMeta+s");
        await expect.poll(events).toContain("closed");
        await page
          .getByText(/Home Assistant denied access. Your draft is still open/)
          .first()
          .waitFor();
        assert.equal(await home.read("Automation"), original);
        await line(edited).waitFor();
        console.log(
          "Denied a protected save and closed the session without publishing",
        );
        await command("Reconnect to Home Assistant");
        await status("Test Home").waitFor();
        await expect.poll(events).toContain("negotiated");
        await home.restart();
        await expect
          .poll(() => events().filter((e) => e === "negotiated").length, {
            timeout: 60000,
          })
          .toBe(2);
        // While it is away, the status bar names the home as well.
        await status(/^\s*Test Home\s*$/).waitFor();
        await line(edited).waitFor();
        assert.equal(await home.read("Automation"), original);
        console.log(
          "Renegotiated after restarting Home Assistant with a pending edit",
        );
        await home.changeDescription("Automation", remote);
        await status("Changed in Home Assistant").waitFor();
        await line(edited).click();
        await page.keyboard.press("ControlOrMeta+s");
        await page
          .getByRole("button", { name: "Resolve Changes…", exact: true })
          .first()
          .waitFor();
        assert.equal(events().filter((e) => e === "denied").length, 1);
        assert.equal(await home.read("Automation"), remote);
        await line(edited).waitFor();
        await command("Close Editor", "View");
        await line(edited).waitFor({ state: "hidden" });
        await command("Open Local Draft…");
        await rows
          .filter({ hasText: "browser_smoke" })
          .filter({ hasText: "Kept as a draft" })
          .first()
          .waitFor();
        await page.keyboard.press("Escape");
        console.log(
          "Closed the draft and verified local recovery before stopping Studio",
        );
      } finally {
        rmSync(journal, { force: true });
      }
    });
    // A replacement Studio backend has the same logical address and
    // display name but a different authenticated administrator.
    const replacement = await assistant(
      join(dirname(journal), "replacement-home"),
    );
    try {
      await run(
        context,
        async (page) => {
          await page
            .locator(".notification-toast")
            .filter({ hasText: "different Home Assistant account" })
            .first()
            .waitFor();
          const { status, command, rows, line } = controls(page);
          assert.equal(await status("Test Home").count(), 0);
          await command("Open Local Draft…");
          await rows.filter({ hasText: "browser_smoke" }).first().click();
          await line(edited).waitFor();
          assert.equal(await replacement.read("Automation"), "Original");
          console.log(
            "Kept the conflicting draft offline when Studio presented another account",
          );
        },
        undefined,
        port,
        replacement,
      );
    } finally {
      await replacement.close();
    }
    // Same user, browser storage, extension profile and home. Only the folder changes.
    const other = join(dirname(journal), "other-workspace");
    mkdirSync(other);
    writeFileSync(
      join(other, "configuration.yaml"),
      "homeassistant:\n  name: Test Home\n",
    );
    await launch(async (page) => {
      const { rows, line, status, command } = controls(page);
      await status("Test Home").waitFor();
      await command("Open Automation");
      await rows.filter({ hasText: "Browser smoke" }).first().click();
      await line(/^description:/).waitFor();
      assert.equal(
        await line(edited).count(),
        0,
        "Recovered a draft belonging to another workspace",
      );
      await line(remote).waitFor();
      console.log(
        "A second workspace opened the saved automation without the first workspace’s draft",
      );
    }, other);
    await launch(async (page) => {
      const { rows, line, status, command } = controls(page);
      await status("Test Home").waitFor();
      await command("Open Local Draft…");
      await rows.filter({ hasText: "browser_smoke" }).first().click();
      await line(edited).waitFor();
      await status(/Changed in Home Assistant|Save to Test Home/).waitFor();
      await line(edited).click();
      await page
        .locator(".editor-actions:visible [aria-label^='Compare with Saved']")
        .first()
        .click();
      await rows.filter({ hasText: "What Home Assistant has now." }).click();
      await page
        .locator(".tab.active")
        .filter({ hasText: "Saved ↔ Draft" })
        .waitFor();
      await line(remote).waitFor();
      await line(edited).waitFor();
      await command("Close Editor", "View");
      await command("Reload from Home Assistant");
      await page.getByRole("button", { name: "Reload", exact: true }).click();
      await line(remote).waitFor();
      assert.equal(await home.read("Automation"), remote);
      console.log(
        "Recovered a conflicting local draft after restarting Studio and compared both versions",
      );
    });
    await home.changeDescription("Automation", original);
  } finally {
    await context.close();
  }
}
