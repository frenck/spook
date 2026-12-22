import { arrowDownTo, menuAction } from "../keyboard.mjs";
import { connect } from "../debug/socket.mjs";
import { expect } from "playwright/test";

async function command(page, name) {
  const picker = page.locator(".quick-input-widget");
  // A refresh of the References view can reclaim focus as the palette opens.
  // Retry only before dispatching the command.
  for (let attempt = 0; ; attempt++) {
    await page.keyboard.press("F1");
    try {
      await picker
        .locator("input")
        .first()
        .fill(">" + name, { timeout: 2000 });
      await picker
        .locator(".monaco-list-row.focused:visible")
        .filter({ hasText: name })
        .first()
        .waitFor({ timeout: 2000 });
      break;
    } catch (error) {
      if (error.name !== "TimeoutError" || attempt === 2) throw error;
      await page.keyboard.press("Escape");
    }
  }
  await page.keyboard.press("Enter");
}

export async function checkWelcome(page) {
  const ghost = page.locator('.activitybar [aria-label^="Spook"]').first();
  const tab = page
    .locator(".tab.active")
    .filter({ hasText: "Welcome to Spook" });
  for (let i = 0; i < 2; i++) {
    await ghost.click();
    await expect(tab).toBeVisible({ timeout: 10000 });
    // The page takes the keyboard focus before it can pass on a shortcut.
    await page
      .frameLocator("iframe.webview:visible")
      .frameLocator("#active-frame")
      .locator("h1")
      .first()
      .waitFor();
    await page.keyboard.press("ControlOrMeta+w");
    await expect(tab).toBeHidden();
    await page.keyboard.press("ControlOrMeta+Shift+e");
    await page.locator(".sidebar .explorer-viewlet").waitFor();
  }
  console.log("Reopened the disconnected Spook welcome page twice");
}

export async function checkOrganize(page, home) {
  const picker = page.locator(".quick-input-widget");
  const input = picker.locator("input").first();
  const rows = picker.locator(".monaco-list-row:visible");
  async function enter(prompt, value) {
    await picker.getByText(prompt, { exact: false }).first().waitFor();
    await input.fill(value);
    await page.keyboard.press("Enter");
  }
  async function pick(text) {
    await rows.filter({ hasText: text }).first().click();
  }
  async function create() {
    await pick("Use default icon");
    const button = page.getByRole("button", { name: "Create", exact: true });
    await button.click();
    await button.waitFor({ state: "hidden" });
  }
  await command(page, "Home Assistant: Focus on Devices and Entities View");
  await page
    .getByRole("treeitem", { name: /Unassigned/ })
    .first()
    .waitFor();
  await command(page, "Spook: New Floor");
  await enter("Name", "Demo basement");
  await enter("Floor level", "-1");
  await create();
  const floor = page.getByRole("treeitem", { name: /Demo basement/ }).first();
  await floor.waitFor();
  console.log("Created a basement");
  await command(page, "Spook: New Area");
  await enter("Name", "Demo room");
  await pick("Demo basement");
  await create();
  const client = await connect(home);
  try {
    await expect
      .poll(async () => {
        const areas = await client.request("config/area_registry/list");
        return areas.find((a) => a.name === "Demo room")?.floor_id;
      })
      .toBe("demo_basement");
  } finally {
    client.close();
  }
  await expect(floor).toHaveAttribute("aria-expanded", /true|false/);
  if ((await floor.getAttribute("aria-expanded")) === "false")
    await floor.locator(".monaco-tl-twistie").click();
  await page
    .getByRole("treeitem", { name: /Demo room/ })
    .first()
    .waitFor();
  const area = page.getByRole("treeitem", { name: /^Demo room,/ }).first();
  await area.click();
  await area.and(page.locator(".focused")).waitFor();
  await page.keyboard.press("F2");
  await expect(input).toHaveValue("Demo room");
  await input.fill("Test lounge");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await page.getByRole("treeitem", { name: /^Test lounge,/ }).waitFor();
  console.log("Renamed an area by keyboard under its floor");

  const tree = page.getByRole("tree", {
    name: "Devices and Entities",
    exact: true,
  });
  const group = tree.getByRole("treeitem", { name: /^Unassigned,/ });
  await group.locator(".monaco-tl-twistie").click();
  await group.and(page.locator('[aria-expanded="true"]')).waitFor();
  await tree.and(page.locator(":focus")).waitFor();
  const lamp = tree
    .getByRole("treeitem", { name: /light\.hallway,/ })
    .and(page.locator(".focused"));
  await arrowDownTo(page, lamp, 80);
  await menuAction(page, "Move to Area…");
  await pick("Test lounge");
  await page.getByRole("button", { name: "Move", exact: true }).click();
  const observer = await connect(home);
  try {
    await expect
      .poll(
        async () =>
          (
            await observer.request("config/entity_registry/get", {
              entity_id: "light.hallway",
            })
          ).area_id,
      )
      .toBe("demo_room");
    console.log("Verified the light moved in Home Assistant");
    await command(page, "Home Assistant: Focus on Devices and Entities View");
    await page.keyboard.press("Home");
    const room = tree.getByRole("treeitem", {
      name: /^Test lounge,.*1 entity/,
    });
    await room.waitFor();
    if ((await room.getAttribute("aria-expanded")) === "false")
      await room.locator(".monaco-tl-twistie").click();
    const moved = tree.getByRole("treeitem", { name: /light\.hallway,/ });
    await moved.click();
    const details = page
      .frameLocator("iframe.webview:visible")
      .frameLocator("#active-frame");
    await expect(details.locator("h1")).toContainText("Hallway");
    const state = details.locator("#state");
    await expect(state).toHaveText(/^off$/i);
    await details
      .locator("#attributes dt")
      .filter({ hasText: "friendly_name" })
      .waitFor();
    await details.getByRole("slider", { name: "Recorded states" }).waitFor();
    await details.getByRole("button", { name: "1h", exact: true }).click();
    await expect(details.locator("#limit")).toBeEmpty();
    await expect(details.locator("#usage-count")).toHaveText(/^[1-9]\d*\+?$/);
    await details.getByRole("tab", { name: "Used in" }).click();
    await details
      .locator("#matches button")
      .filter({ hasText: "Hallway lighting" })
      .first()
      .waitFor();
    await details.getByRole("tab", { name: "Overview" }).click();
    console.log("Inspected inline attributes, history and saved references");
    // This light is backed by the isolated hallway fixture's number helper.
    const setOutput = (value) =>
      observer.request("call_service", {
        domain: "input_number",
        service: "set_value",
        service_data: { entity_id: "input_number.hallway_output", value },
      });
    try {
      await setOutput(255);
      await expect(state).toHaveText(/^on$/i);
    } finally {
      await setOutput(0);
    }
    await expect(state).toHaveText(/^off$/i);
    await expect(details.locator("#usage-count")).toHaveText(/^[1-9]\d*\+?$/);
    await details.getByRole("tab", { name: "Used in" }).click();
    await details
      .locator("#matches button")
      .filter({ hasText: "Hallway lighting" })
      .first()
      .click();
    await page
      .locator(".monaco-editor .view-line:visible")
      .filter({ hasText: "light.hallway" })
      .first()
      .waitFor();
    await page.keyboard.press("ControlOrMeta+w");
    await details.locator("h1").waitFor();
    await page.locator(".tab.active").filter({ hasText: "Hallway" }).click();
    await page.keyboard.press("ControlOrMeta+w");
    await details.locator("h1").waitFor({ state: "hidden" });
    console.log("Watched the entity tab follow the simulated light on and off");
    await moved.dragTo(group);
    await page.getByRole("button", { name: "Move", exact: true }).click();
    await expect
      .poll(
        async () =>
          (
            await observer.request("config/entity_registry/get", {
              entity_id: "light.hallway",
            })
          ).area_id,
      )
      .toBeNull();
    if ((await group.getAttribute("aria-expanded")) === "true")
      await group.locator(".monaco-tl-twistie").click();
    console.log("Dragged the light back to Unassigned");
    await observer.request("config/area_registry/delete", {
      area_id: "demo_room",
    });
    await observer.request("config/floor_registry/delete", {
      floor_id: "demo_basement",
    });
  } finally {
    observer.close();
  }

  await checkDocumentRename(page, home);
}

async function checkDocumentRename(page, home) {
  const tabs = page.locator(".tabs-container .tab");
  const count = await tabs.count();
  const input = page.locator(".quick-input-widget input").first();
  const folder = page.getByRole("treeitem", { name: /^Automations\b/ }).first();
  for (const [before, after] of [
    ["Browser smoke", "Test rename"],
    ["Test rename", "Browser smoke"],
  ]) {
    await command(page, "Home Assistant: Focus on Home View");
    await folder.waitFor();
    if ((await folder.getAttribute("aria-expanded")) === "false")
      await folder.locator(".monaco-tl-twistie").click();
    await folder.and(page.locator('[aria-expanded="true"]')).waitFor();
    await page
      .getByRole("treeitem", { name: new RegExp("^" + before + ",") })
      .first()
      .waitFor({ timeout: 5000 });
    await page.keyboard.press("Home");
    const row = page
      .getByRole("treeitem", { name: new RegExp("^" + before + ",") })
      .and(page.locator(".focused"));
    await arrowDownTo(page, row, 8);
    await page.keyboard.press("F2");
    await expect(input).toHaveValue(before);
    await input.fill(after);
    await page.keyboard.press("Enter");
    await expect.poll(async () => await home.automationAlias()).toBe(after);
    await expect(tabs).toHaveCount(count);
    console.log("Verified automation alias", after);
  }
}
