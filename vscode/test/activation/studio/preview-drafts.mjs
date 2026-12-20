import assert from "node:assert/strict";
import { expect } from "playwright/test";
import { browserDashboard, dashboard } from "../web/home/dashboard.mjs";

const drafts = [
  {
    kind: "Script",
    id: "script.browser_smoke",
    field: "description",
    value: "Studio script",
  },
  {
    kind: "Dashboard",
    id: "browser-test",
    field: "title",
    value: "Studio dashboard",
  },
];

function controls(page, workbench, home) {
  const { keyboard } = page;
  const rows = () =>
    workbench.locator(".quick-input-widget .monaco-list-row:visible");
  const line = (hasText) =>
    workbench
      .locator(".monaco-editor .view-line:visible")
      .filter({ hasText })
      .first();
  const status = (hasText) =>
    workbench.locator(".statusbar-item:visible").filter({ hasText }).first();
  async function command(name, category = "Spook") {
    await keyboard.press("F1");
    await workbench
      .locator(".quick-input-widget input")
      .first()
      .fill(">" + category + ": " + name);
    await rows().filter({ hasText: name }).first().click();
  }
  async function unchanged() {
    for (const { kind } of drafts)
      assert.equal(await home.read(kind), "Original");
  }

  return { keyboard, rows, line, status, command, unchanged };
}

export async function stagePreviewDrafts(page, workbench, home) {
  const { keyboard, rows, line, status, command, unchanged } = controls(
    page,
    workbench,
    home,
  );
  await status("Test Home").waitFor();
  await (await workbench.frameElement()).focus();
  await unchanged();
  for (const { kind, field, value } of drafts) {
    await command("Open " + kind);
    await rows().filter({ hasText: "Browser smoke" }).first().click();
    await line(field + ": Original").click();
    await keyboard.press("End");
    for (const char of "Original") await keyboard.press("Shift+ArrowLeft");
    await keyboard.insertText(value);
    await line(field + ": " + value).waitFor();
  }
  // VS Code's Save All stages both drafts locally. The Spook shortcut publishes.
  await command("Save All", "File");
  await workbench.locator(".tab.dirty").first().waitFor({ state: "hidden" });
  await status("Local draft").waitFor();
  await command("Close All Editors", "View");
  await workbench.locator(".tab.active").first().waitFor({ state: "hidden" });
  await command("Open Local Draft…");
  for (const { id } of drafts)
    await rows()
      .filter({ hasText: id })
      .filter({ hasText: "Saved locally" })
      .waitFor();
  await keyboard.press("Escape");
  await unchanged();
}

export async function checkSeparatePanel(page, workbench, home) {
  const { status, command, unchanged } = controls(page, workbench, home);
  await status("Test Home").waitFor();
  await (await workbench.frameElement()).focus();
  await command("Open Local Draft…");
  await workbench
    .locator(".notifications-toasts")
    .getByText("No local drafts in this workspace.", { exact: true })
    .first()
    .waitFor();
  await unchanged();
  console.log(
    "A different Ingress path isolated the original workspace drafts",
  );
}

async function openPreviewDrafts(page, workbench, home) {
  const ui = controls(page, workbench, home);
  const { rows, line, status, command, unchanged } = ui;
  await unchanged();
  await status("Test Home").waitFor();
  await (await workbench.frameElement()).focus();
  for (const { kind, id, field, value } of drafts) {
    await command("Open Local Draft…");
    await rows()
      .filter({ hasText: id })
      .filter({ hasText: "Saved locally" })
      .click();
    const expected = (kind === "Dashboard" ? "- " : "") + field + ": " + value;
    await expect(line(expected)).toHaveText(expected, { timeout: 15000 });
    await status("Local draft").waitFor();
  }
  await unchanged();
  return ui;
}

export async function checkPreviewDrafts(page, workbench, home) {
  const { command, unchanged } = await openPreviewDrafts(page, workbench, home);
  await command("Close All Editors", "View");
  await workbench.locator(".tab.active").first().waitFor({ state: "hidden" });
  await unchanged();
}

export async function recoverPreviewDrafts(page, workbench, home) {
  const { line, status, command } = await openPreviewDrafts(
    page,
    workbench,
    home,
  );

  // Publish only after both buffers have been recovered in the new frame.
  for (const { kind, field, value } of [...drafts].reverse()) {
    await line(field + ": " + value).click();
    await command("Save to Home Assistant");
    await expect.poll(() => home.read(kind), { timeout: 15000 }).toBe(value);
    await status("Local draft").waitFor({ state: "hidden" });
    if (kind === "Dashboard") {
      assert.equal(await home.read("Script"), "Original");
      assert.deepEqual(
        await dashboard(home.url, home.token),
        browserDashboard(value),
      );
    }
    await command("Close Editor", "View");
    await line(field + ": " + value).waitFor({ state: "hidden" });
  }
  console.log(
    "Recovered a script and dashboard after restarting Studio through Ingress and published each separately",
  );
}
