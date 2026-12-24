import { focusSidebarViews, menuAction } from "../keyboard.mjs";
import { reviewFix } from "../review.mjs";
import { checkCardReview } from "./card-review.mjs";
import { checkSubscriptions } from "./subscriptions.mjs";
import { installBlueprint } from "../hallway/blueprint-home.mjs";
import { checkBlueprint } from "../hallway/blueprint.mjs";
import { checkMovieNight } from "../hallway/movie-night.mjs";
import {
  browserDashboard,
  checkCustomCard,
  dashboard,
  withDashboardTypes,
  withSiblingEdit,
} from "./home/dashboard.mjs";
import { checkComparedInputs } from "../hallway/compare-inputs.mjs";
import { checkFindEntity } from "../hallway/find-entity.mjs";
import { checkHallway } from "../hallway/hallway.mjs";
import { installHallway } from "../hallway/hallway-fixture.mjs";
import { openHomeEditor } from "../home-editor.mjs";
import { renameView } from "../rename-view.mjs";
import {
  setSpookEnabled,
  createCategory,
  labelAutomation,
  verifyCategory,
} from "./home/categories.mjs";
import { checkSchedules } from "./home/schedules.mjs";
import assert from "node:assert/strict";
import { checkRepeatVisits } from "../hallway/entity-runs.mjs";
import { appendFileSync, readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { assistant } from "./home/assistant.mjs";
import { workbench } from "./workbench.mjs";

// Check the packaged extension and loaded integration on the same connection.
// Ignore auth frames and keep only the two comparisons, never raw messages.
function watchRelease(page, url) {
  const { version, editor_version: editor } = JSON.parse(
    readFileSync("dist/release.json", "utf8"),
  );
  assert.match(editor, /^\d+\.\d+\.\d+$/);
  const endpoint = url.replace("http:", "ws:") + "/api/websocket";
  let extension, integration, connected;
  function message(payload) {
    try {
      return JSON.parse(payload);
    } catch {
      // A parser error can include the frame contents.
      return undefined;
    }
  }
  function observe(socket) {
    if (socket.url() !== endpoint) return;
    function offer({ payload }) {
      if (
        typeof payload !== "string" ||
        !payload.includes('"spook/editor/compatibility"')
      )
        return;
      const request = message(payload);
      if (request?.type !== "spook/editor/compatibility") return;
      socket.off("framesent", offer);
      const { id } = request;
      const matches = request.version === editor;
      function reply({ payload }) {
        const response = message(payload);
        if (response?.type !== "result" || response.id !== id) return;
        socket.off("framereceived", reply);
        if (response.success !== true || response.result?.reason !== null)
          return;
        connected = socket;
        extension = matches;
        integration = response.result.version === version;
      }
      socket.on("framereceived", reply);
    }
    socket.on("framesent", offer);
  }
  page.on("websocket", observe);
  return () => {
    page.off("websocket", observe);
    assert.notEqual(
      extension,
      undefined,
      "Missing successful Spook compatibility exchange",
    );
    assert.ok(extension, "Expected the running extension to be " + editor);
    assert.ok(
      integration,
      "Expected the loaded Spook integration to be " + version,
    );
    console.log(
      "Verified extension and integration versions against release " + version,
    );
    return connected;
  };
}

// Opening a file reveals its row, which can scroll the shortcuts out of sight.
async function topOfHome(page, command) {
  await command("Focus on Home View", "Home Assistant: ");
  await page.keyboard.press("Home");
}

async function checkSidebarKeyboard(page, command, picker) {
  async function invoke(name) {
    await command(
      name,
      name.startsWith("Focus on ") ? "Home Assistant: " : "Spook: ",
    );
    await picker.waitFor({ state: "hidden" });
  }
  await invoke("Focus on Local Drafts View");
  await page
    .locator(".sidebar .pane-header:visible")
    .filter({ hasText: /^Local Drafts/ })
    .waitFor();
  await invoke("Refresh Local Drafts");

  const home = page.getByRole("tree", {
    name: "Devices and Entities",
    exact: true,
  });
  // Right after signing in the view can still be empty. The focus then goes to
  // its welcome message, and not to the tree that replaces it.
  async function focusHome() {
    const focused = home.and(page.locator(":focus"));
    for (let attempt = 0; ; attempt++) {
      await invoke("Focus on Devices and Entities View");
      try {
        await focused.waitFor({ timeout: 5000 });
        return;
      } catch (error) {
        if (error.name !== "TimeoutError" || attempt === 2) throw error;
      }
    }
  }
  await focusHome();
  const { keyboard } = page;
  const unassigned = home.getByRole("treeitem", { name: /^Not in an area,/ });
  await unassigned.waitFor();
  // A reconnect can refresh the root rows while the folder is opening.
  const expanded = unassigned.and(page.locator('[aria-expanded="true"]'));
  for (let i = 0; i < 3 && !(await expanded.count()); i++) {
    await home.and(page.locator(":focus")).waitFor();
    await keyboard.press("End");
    await unassigned.and(page.locator(".focused")).waitFor();
    await keyboard.press("ArrowRight");
    if (i < 2)
      await expanded.waitFor({ timeout: 1000 }).catch((error) => {
        if (error.name !== "TimeoutError") throw error;
      });
  }
  await expanded.waitFor();

  // Device groups precede the loose entities. Follow the spoken ID instead
  // of relying on the number of devices installed on the test home.
  const entity = /input_number\.hallway_lux/;
  const helper = home.getByRole("treeitem", { name: entity });
  await home.locator('[aria-level="2"]').first().waitFor();
  const selected = helper.and(page.locator(".focused"));
  for (let i = 0; i < 30 && !(await selected.isVisible()); i++)
    await keyboard.press("ArrowDown");
  await selected.waitFor();
  const id = await selected.getAttribute("id");
  assert.ok(id);
  assert.equal(await home.getAttribute("aria-activedescendant"), id);

  await menuAction(page, "Watch or Stop Watching an Entity");
  const watch = page.getByRole("tree", { name: "Watch", exact: true });
  await page
    .locator(".sidebar .pane:focus-within .pane-header")
    .filter({ hasText: /^(?:Spook: )?Watch/ })
    .waitFor();
  const pin = watch.getByRole("treeitem", {
    name: /input_number\.hallway_lux, .*Watched/,
  });
  await pin.waitFor();
  await keyboard.press("Home");
  await pin.and(page.locator(".focused")).waitFor();
  await menuAction(page, "Remove from Watch");
  await pin.waitFor({ state: "hidden" });
  await page
    .locator(".sidebar .message:visible")
    .filter({ hasText: "Right-click an automation or script" })
    .waitFor();
  await focusHome();
  await invoke("Refresh Entities");
  console.log(
    "Used Shift+F10 to watch and remove the hallway helper and refreshed both sidebar views by keyboard",
  );
}

const testHome = (root) =>
  assistant(root, (config) => {
    installHallway(config);
    installBlueprint(config);
    appendFileSync(
      config + "/scripts.yaml",
      `
visit_example:
  alias: Visit example
  sequence:
    - repeat:
        count: 2
        sequence:
          - action: input_boolean.turn_on
            target:
              entity_id: input_boolean.sleep_mode
`,
    );
  });
await workbench(testHome, async ({ home, page, command, status, picker }) => {
  await checkSchedules(home);
  const label = "Browser routines";
  await labelAutomation(home, label);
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
  const verifyRelease = watchRelease(page, home.url);
  async function signIn(disabled = false) {
    await command("Open by Name…");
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
    if (disabled) {
      const retry = page
        .locator(".notification-toast")
        .filter({ hasText: "Spook is disabled" })
        .getByRole("button", { name: "Retry Connection", exact: true });
      await retry.waitFor();
      await setSpookEnabled(home, true);
      await retry.click();
    }
    await status("Test Home");
  }
  await setSpookEnabled(home, false);
  await signIn(true);
  const firstConnection = verifyRelease();
  // The first command must resume after browser sign-in, even in an empty window.
  await picker
    .getByText(/Open Item · Test Home/)
    .first()
    .waitFor();
  console.log("Resumed Open after re-enabling Spook in the disposable home");
  await picker.locator("input").first().fill("automation.browser_smoke");
  await picker
    .locator(".monaco-list-row:visible")
    .filter({ hasText: "Browser smoke" })
    .first()
    .click();
  await page
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: "description: Original" })
    .first()
    .waitFor();
  await command("View: Close Editor", "");
  console.log("Opened a managed automation directly after first sign-in");
  await withDashboardTypes(home, async () => {
    await command("Open Dashboard");
    const rows = picker.locator(".monaco-list-row:visible");
    await rows
      .filter({ hasText: "Picker empty" })
      .filter({ hasText: "Generated" })
      .click();
    await page
      .getByText(/There is no saved dashboard configuration to edit/)
      .first()
      .waitFor();
    await page
      .getByRole("button", { name: "View in Home Assistant", exact: true })
      .first()
      .waitFor();
    await command("Notifications: Clear All Notifications", "");
    await command("Open Dashboard");
    await rows
      .filter({ hasText: "Picker strategy" })
      .filter({ hasText: "Stored strategy" })
      .click();
    const lines = page.locator(".monaco-editor .view-line:visible");
    await lines
      .filter({ hasText: /^strategy:/ })
      .first()
      .waitFor();
    await lines.filter({ hasText: "type: original-states" }).first().waitFor();
    await command("View: Close Editor", "");
  });
  console.log("Distinguished a stored strategy from a generated dashboard");
  function responseFor(path) {
    return page.context().waitForEvent("response", {
      timeout: 30000,
      predicate: (response) =>
        response.url() === home.url + path &&
        response.request().method() === "POST" &&
        response.ok(),
    });
  }
  // The home name stays visible until the replacement connection is ready.
  // Wait for Session.switchTo to retire the previous WebSocket.
  const nextConnection = watchRelease(page, home.url);
  await Promise.all([
    firstConnection.waitForEvent("close", { timeout: 30000 }),
    responseFor("/auth/token"),
    command("Reconnect to Home Assistant"),
  ]);
  await status("Test Home");
  const restored = nextConnection();
  await checkFindEntity(page, home);
  await command("Search Devices, Areas and Entities…");
  await picker
    .getByText("Search Devices, Areas and Entities · Test Home", {
      exact: true,
    })
    .waitFor();
  await picker.locator("input").first().fill(label);
  await page.keyboard.press("Enter");
  await picker.getByText(label, { exact: true }).first().click();
  await picker
    .getByPlaceholder(
      "Filter by entity ID, name, alias, location, label or state",
    )
    .waitFor();
  await picker
    .getByText("automation.browser_smoke", { exact: true })
    .first()
    .click();
  await picker
    .locator(".monaco-list-row:visible")
    .filter({ hasText: "Copy entity ID" })
    .first()
    .waitFor();
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "hidden" });
  console.log("Inspected the automation through its matching label");
  await command("Find Entity…");
  await picker.getByText("Find entity · Test Home", { exact: true }).waitFor();
  await picker.locator("input").first().fill("script.browser_smoke");
  const scriptRow = picker
    .locator(".monaco-list-row:visible")
    .filter({ hasText: "script.browser_smoke" })
    .first();
  await scriptRow.hover();
  await scriptRow.locator(".codicon-go-to-file").click();
  await page
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: /^sequence:/ })
    .first()
    .waitFor();
  await command("View: Close Editor", "");
  console.log("Opened a script definition directly from Find Entity");
  await checkComparedInputs(page, home);
  await checkMovieNight(page, home);
  await checkHallway(page, home);
  await command("View: Close Editor", "");
  await checkSubscriptions(page, command, picker, restored);
  await checkRepeatVisits(page, home);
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
      await line
        .filter({ hasText: "minutes:" })
        .first()
        .locator("span")
        .getByText(/^minutes:?$/)
        .first()
        .hover();
      // A trigger that only listens says so here, not on its line. VS Code
      // writes the spaces of a hover as non-breaking ones.
      await hover
        .filter({
          hasText: /Trigger\slistening\sfor\schanges|Trigger\sfired\sat/,
        })
        .first()
        .waitFor();
      assert.equal(
        await page.evaluate(() =>
          [...document.querySelectorAll(".monaco-editor .view-line span")].some(
            // VS Code draws after-text using a CSS pseudo-element.
            (element) =>
              getComputedStyle(element, "::after").content.includes(
                "Listening",
              ),
          ),
        ),
        false,
      );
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
      // The time condition's verdict depends on when this test runs.
      await command("Show Live Checks");
      const condition = picker.getByRole("option", {
        name: /Line \d+ .*Condition (?:passes|does not pass)/,
      });
      await picker
        .getByPlaceholder("Choose a trigger or condition to go to its YAML")
        .fill("Condition");
      await condition.waitFor();
      await page.waitForFunction(
        (row) =>
          row.id &&
          document.activeElement?.getAttribute("aria-activedescendant") ===
            row.id,
        await condition.elementHandle(),
      );
      const number = (await condition.textContent()).match(/Line\s+(\d+)/);
      assert.ok(number);
      await page.keyboard.press("Enter");
      await picker.waitFor({ state: "hidden" });
      await status("Ln " + number[1] + ", Col ");
      console.log(
        "Verified schedule hovers and followed the accessible live condition to its YAML line",
      );
    }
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
    if (kind === "Script") {
      await line.filter({ hasText: "states('automation." }).first().click();
      await page.keyboard.press("End");
      for (const char of `smoke') }}"`) await page.keyboard.press("ArrowLeft");
      await command("Find Where an Entity Is Used");
      const hit = picker
        .locator(".monaco-list-row:visible")
        .filter({ hasText: "script.browser_smoke" })
        .filter({ hasText: "Line " })
        .first();
      await hit.click();
      await picker.waitFor({ state: "hidden" });
      console.log(
        "Found a managed entity reference and returned to the matching script",
      );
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
      // Exercise Go to Definition without publishing a change to the script.
      const state = line.filter({ hasText: "states('automation." }).first();
      await state.click();
      await page.keyboard.press("End");
      for (const char of `') }}"`) await page.keyboard.press("ArrowLeft");
      for (const char of "automation.browser_smoke")
        await page.keyboard.press("Shift+ArrowLeft");
      await page.keyboard.insertText("sun.sun");
      const sun = line.filter({ hasText: "states('sun.sun')" }).first();
      await sun.waitFor();
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("F12");
      await page
        .locator(".tab.active")
        .filter({ hasText: "Entity snapshot.txt" })
        .waitFor();
      await picker
        .locator(".monaco-list-row:visible")
        .filter({ hasText: "Copy entity ID" })
        .filter({ hasText: "sun.sun" })
        .waitFor();
      await page.keyboard.press("Escape");
      await picker.waitFor({ state: "hidden" });
      await line.filter({ hasText: "sun.sun" }).first().waitFor();
      await line.filter({ hasText: "State at lookup" }).first().waitFor();
      await command("View: Close Editor", "");
      await open();
      await sun.click();
      await page.keyboard.press("ControlOrMeta+z");
      await state.waitFor();
      console.log("Opened the sun.sun snapshot and returned to the script");
    }
    if (kind === "Dashboard") {
      // Monaco virtualizes the preview. Keep the source and copied card
      // visible together so the review can assert both names and siblings.
      await page.setViewportSize({ width: 1280, height: 1080 });
      await status("View Saved Dashboard");
      await page.waitForFunction(() =>
        [...document.querySelectorAll(".monaco-editor .view-line")].some(
          (row) =>
            row.offsetWidth &&
            row.textContent.includes("mdi:door") &&
            [...row.querySelectorAll("span")].some((span) =>
              getComputedStyle(span, "::before").content.includes(
                "image/svg+xml",
              ),
            ),
        ),
      );
      console.log(
        "Verified the dashboard icon preview and saved dashboard shortcut",
      );
      // Review a correction in a managed draft without publishing the draft.
      const originalName = line.filter({ hasText: "name: Kitchen" }).first();
      const misspelled = line.filter({ hasText: "namee: Kitchen" }).first();
      await originalName.click();
      await page.keyboard.press("End");
      for (const char of ": Kitchen") await page.keyboard.press("ArrowLeft");
      await page.keyboard.insertText("e");
      await misspelled.waitFor();
      await page.keyboard.press("ArrowLeft");
      await page
        .locator(".monaco-editor .squiggly-warning:visible")
        .first()
        .waitFor();
      const unchanged = async () =>
        assert.deepEqual(
          await dashboard(home.url, home.token),
          browserDashboard(),
        );
      await reviewFix(page, "Review “namee” → “name”…", async () => {
        await misspelled.waitFor();
        await unchanged();
      });
      await originalName.waitFor();
      await unchanged();
      await command("View: Focus Active Editor Group", "");
      await page.keyboard.press("ControlOrMeta+z");
      await misspelled.waitFor();
      await page.keyboard.press("ControlOrMeta+z");
      await originalName.waitFor();
      await page.locator(".tab.active:not(.dirty)").first().waitFor();
      await status("View Saved Dashboard");
      await unchanged();
      console.log(
        "Reviewed and undid a dashboard field correction by keyboard without publishing",
      );
      await expectSuggestion("state_content: step", "step", "max");
      console.log("Suggested a live attribute on the managed dashboard tile");
      // Check completion before the references view can load the other file.
      await expectSuggestion(
        "navigation_path: /closed-test/",
        "",
        "/closed-test/kitchen",
      );
      await line.filter({ hasText: "path: night" }).first().click();
      await page.keyboard.press("End");
      await page.keyboard.press("ArrowLeft");
      await command("Find All References", "References: ");
      const results = page.locator(".sidebar:visible .monaco-list-row:visible");
      // References reveals the first match asynchronously and rebuilds the
      // tree. Wait for that reveal before expanding the other dashboard.
      await results.filter({ hasText: "path: night" }).first().waitFor();
      const entry = results
        .filter({ hasText: "dashboard.closed-test.yaml" })
        .first();
      if ((await entry.getAttribute("aria-expanded")) === "false")
        await entry.locator(".monaco-tl-twistie").click();
      const use = results.filter({ hasText: "/browser-test/night" }).first();
      await use.waitFor();
      await command("Clear", "References: ");
      await use.waitFor({ state: "hidden" });
      await renameView(page, "night", "evening", "closed-test", false);
      console.log(
        "Cancelled a managed view rename without changing the dashboard",
      );
      console.log(
        "Verified view completion and references from an unopened managed dashboard",
      );
    }
    async function replaceEnd(before, after) {
      await line.filter({ hasText: before }).first().click();
      await page.keyboard.press("End");
      for (let i = 0; i < before.length; i++)
        await page.keyboard.press("Shift+ArrowLeft");
      await page.keyboard.insertText(after);
      await line.filter({ hasText: after }).first().waitFor();
    }
    await replaceEnd("Original", "Updated");
    if (kind === "Dashboard") {
      await page
        .locator(".statusbar-item:visible")
        .filter({ hasText: "View Saved Dashboard" })
        .waitFor({ state: "hidden" });
      await replaceEnd("Kitchen", "Open kitchen");
      await checkCardReview(page, picker, home);
      await line
        .filter({ hasText: "mdi:door" })
        .first()
        .click({ position: { x: 12, y: 6 } });
      await page.keyboard.press("End");
      await page.keyboard.insertText("-open");
      await line.filter({ hasText: "mdi:door-open" }).first().waitFor();
      await line.filter({ hasText: "name: Open kitchen" }).first().click();
      await command("Show Dashboard References");
      await picker
        .locator(".monaco-list-row:visible")
        .filter({ hasText: "/closed-test" })
        .first()
        .click();
      await picker.waitFor({ state: "hidden" });
      assert.deepEqual(
        await dashboard(home.url, home.token),
        browserDashboard(),
      );
    }
    await line.filter({ hasText: "Updated" }).first().waitFor();
    if (kind === "Automation") {
      await command("Show Local Drafts");
      await picker.waitFor({ state: "hidden" });
      const tree = page.getByRole("tree", {
        name: "Local Drafts",
        exact: true,
      });
      const draft = tree.getByRole("treeitem", {
        name: /Browser smoke, automation\.browser_smoke, .*Unsaved changes, Automation/,
      });
      await draft.waitFor({ timeout: 10000 });
      await tree.and(page.locator(":focus")).waitFor();
      await page.keyboard.press("Home");
      const selected = draft.and(page.locator(".focused"));
      for (let i = 0; i < 10 && !(await selected.isVisible()); i++)
        await page.keyboard.press("ArrowDown");
      await selected.waitFor();
      const id = await selected.getAttribute("id");
      assert.ok(id);
      assert.equal(await tree.getAttribute("aria-activedescendant"), id);
      await page.keyboard.press("Enter");
      await page
        .locator(".monaco-editor.focused .view-line:visible")
        .filter({ hasText: "description: Updated" })
        .first()
        .waitFor();
      assert.equal(await home.read(kind), "Original");
      console.log(
        "Opened the unpublished automation from Local Drafts by keyboard",
      );
    }
    if (kind === "Automation" || kind === "Script") {
      const row = page
        .locator(".monaco-list-row:visible")
        .filter({ hasText: "Browser smoke" })
        .filter({ hasText: /Unsaved changes|Kept as a draft/ })
        .first();
      await command("Check Local Drafts Against Home Assistant");
      await row
        .filter({ hasText: "Unsaved changes" })
        .filter({ hasText: "Original unchanged" })
        .waitFor({ timeout: 10000 });
      await home.changeDescription(kind, "From Home Assistant");
      await row
        .filter({ hasText: "Changed in Home Assistant" })
        .waitFor({ timeout: 12000 });
      const local = line.filter({ hasText: "description: Updated" }).first();
      await local.click();
      // Saving stages the draft locally before checking the remote revision.
      await page.keyboard.press("ControlOrMeta+s");
      const conflict = page
        .locator(".notification-list-item:visible")
        .filter({ hasText: "Compare with Saved" });
      const resolve = conflict.getByRole("button", {
        name: "Resolve Changes…",
        exact: true,
      });
      await resolve.waitFor();
      await local.waitFor();
      assert.equal(await home.read(kind), "From Home Assistant");
      await resolve.click();
      await picker
        .locator(".monaco-list-row")
        .filter({ hasText: "Keep Draft" })
        .first()
        .click();
      await page
        .locator(".editor-actions:visible")
        .getByRole("button", { name: "Save Both Changes" })
        .first()
        .waitFor();
      await command("Apply to Draft");
      await page
        .locator(".monaco-diff-editor:visible")
        .waitFor({ state: "hidden" });
      await local.waitFor();
      await row
        .filter({ hasText: "Changed in Home Assistant" })
        .waitFor({ state: "hidden", timeout: 10000 });
      assert.equal(await home.read(kind), "From Home Assistant");
      await local.click();
      console.log(
        "Rejected a stale " +
          kind.toLowerCase() +
          " save and resolved the conflict locally",
      );
    }
    async function save() {
      await page.keyboard.press("ControlOrMeta+s");
      for (let i = 0; i < 60 && (await home.read(kind)) !== "Updated"; i++)
        await delay(200);
      assert.equal(await home.read(kind), "Updated");
    }
    if (kind === "Dashboard") {
      // Only an editor with the focus saves to the home.
      await line.filter({ hasText: "title: Updated" }).first().click();
      await save();
      await status("View Saved Dashboard");
    } else {
      const sibling = kind === "Automation" ? "1234567890124" : "input_example";
      await home.withSiblingEdit(kind, sibling, save);
      console.log(
        "Preserved a concurrent sibling edit while saving the " +
          kind.toLowerCase(),
      );
    }
    await command("View: Close Editor", "");
    const changed = line.filter({ hasText: "Updated" }).first();
    await changed.waitFor({ state: "hidden" });
    await open();
    await changed.waitFor();
    if (kind === "Dashboard") {
      await line.filter({ hasText: "name: Open kitchen" }).first().waitFor();
      await line.filter({ hasText: "mdi:door-open" }).first().waitFor();
      const saved = browserDashboard(
        "Updated",
        "Open kitchen",
        "mdi:door-open",
      );
      assert.deepEqual(await dashboard(home.url, home.token), saved);
      const editor = await openHomeEditor(
        page.context().browser(),
        home,
        "1234567890123",
      );
      try {
        await editor.goto(home.url + "/browser-test/night");
        await editor
          .locator("hui-button-card")
          .filter({ hasText: "Open kitchen" })
          .first()
          .waitFor();
        await editor
          .locator("hui-markdown-card")
          .filter({ hasText: "Keep this card" })
          .first()
          .waitFor();
        await checkCustomCard(editor, home);
      } finally {
        await editor.context().close();
      }
      console.log(
        "Rendered the renamed button, sibling markdown and second view with saved custom card options",
      );
      await replaceEnd("Open kitchen", "Local kitchen");
      const local = line.filter({ hasText: "name: Local kitchen" }).first();
      await local.waitFor();
      await withSiblingEdit(home, saved, async (edited) => {
        await page.keyboard.press("ControlOrMeta+s");
        const conflict = page
          .locator(".notification-list-item")
          .filter({ hasText: "Resolve Changes…" });
        const compare = conflict.getByRole("button", {
          name: "Compare with Saved",
          exact: true,
        });
        await compare.waitFor();
        await local.waitFor();
        assert.deepEqual(await dashboard(home.url, home.token), edited);
        await compare.click();
        // Home Assistant changed too, so there are two versions to compare with.
        await picker
          .locator(".monaco-list-row")
          .filter({ hasText: "What Home Assistant has now." })
          .click();
        const diff = page
          .locator(".tab.active")
          .filter({ hasText: "Saved ↔ Draft" });
        await diff.waitFor();
        const summary = page
          .locator(".review-widget:visible")
          .filter({ hasText: "Summary by Spook" });
        await summary.waitFor();
        await line.filter({ hasText: "Remote sibling" }).first().waitFor();
        await local.waitFor();
        await command("View: Close Editor", "");
        await diff.waitFor({ state: "hidden" });
        await summary.waitFor({ state: "hidden" });
        assert.deepEqual(await dashboard(home.url, home.token), edited);
      });
      await local.click();
      await command("Reload from Home Assistant");
      await page
        .locator(".monaco-dialog-box")
        .getByRole("button", { name: "Reload", exact: true })
        .click();
      await line.filter({ hasText: "name: Open kitchen" }).first().waitFor();
      await status("View Saved Dashboard");
      assert.deepEqual(await dashboard(home.url, home.token), saved);
      console.log(
        "Compared a stale dashboard draft without overwriting a sibling edit",
      );
    }
    if (kind === "Script") {
      await replaceEnd("Updated", "Updated twice");
      await home.changeMode(kind, "queued");
      await page.keyboard.press("ControlOrMeta+s");
      const both = page
        .locator(".editor-actions:visible")
        .getByRole("button", { name: "Save Both Changes" })
        .first();
      await both.waitFor();
      // Seeing them together saves nothing yet.
      assert.equal(await home.read(kind), "Updated");
      await both.click();
      for (
        let i = 0;
        i < 60 && (await home.read(kind)) !== "Updated twice";
        i++
      )
        await delay(200);
      assert.equal(await home.read(kind), "Updated twice");
      assert.equal(await home.readMode(kind), "queued");
      await line.filter({ hasText: "mode: queued" }).first().waitFor();
      console.log("Saved both changes to a script after reviewing them");
    }
    if (kind === "Automation") {
      await command("Pin in Home");
      await topOfHome(page, command);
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
    restored.waitForEvent("close", { timeout: 30000 }),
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
  await topOfHome(page, command);
  const homeRows = page.locator(".monaco-list-row:visible");
  const pinned = homeRows.filter({ hasText: /^Pinned/ }).first();
  await pinned.waitFor();
  // The same file is also listed under the local changes. While VS Code redraws
  // the sidebar, that row can be the first match.
  const shortcut = page
    .locator(".monaco-list:visible")
    .filter({ has: pinned })
    .locator(".monaco-list-row:visible")
    .filter({ hasText: "Browser smoke" })
    .first();
  await shortcut.click();
  await page
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: "Updated" })
    .first()
    .waitFor();
  // An editor that still takes the focus closes the menu. Open it again then.
  async function watchAction(row, label) {
    const action = page
      .locator(".monaco-menu:visible")
      .getByText(label, { exact: true })
      .first();
    for (let attempt = 0; ; attempt++) {
      await row.click({ button: "right" });
      try {
        await action.hover({ timeout: 5000 });
        break;
      } catch (error) {
        if (attempt === 2 || error.name !== "TimeoutError") throw error;
        await page.keyboard.press("Escape");
      }
    }
    await page.keyboard.press("Enter");
  }
  await watchAction(shortcut, "Add to Watch");
  const watched = homeRows
    .filter({ hasText: "Browser smoke" })
    .filter({ hasText: /Enabled|Disabled/ })
    .first();
  await watched.waitFor();
  await command("View: Close Editor", "");
  // Closing the editor moves focus, which can dismiss the menu before Enter.
  const definition = page
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: "Updated" })
    .first();
  for (let attempt = 0; ; attempt++) {
    await watchAction(watched, "Open Definition");
    try {
      await definition.waitFor({ timeout: 5000 });
      break;
    } catch (error) {
      if (attempt === 2 || error.name !== "TimeoutError") throw error;
      await page.keyboard.press("Escape");
    }
  }
  await watchAction(watched, "Remove from Watch");
  await watched.waitFor({ state: "hidden" });
  await topOfHome(page, command);
  await pinned.waitFor();
  console.log(
    "Watched a pinned automation, reopened its definition and removed only the watch",
  );
  await shortcut.click({ button: "right" });
  await page
    .locator(".monaco-menu:visible")
    .getByText("Unpin in Home", { exact: true })
    .first()
    .hover();
  await page.keyboard.press("Enter");
  await pinned.waitFor({ state: "hidden" });
  await command("View: Close Editor", "");
  console.log("Verified pinned file, picker and Explorer after reconnect");
  async function groupBy(mode) {
    await command("Group Home By…");
    await picker.getByText(mode, { exact: true }).click();
    await picker.waitFor({ state: "hidden" });
  }
  await groupBy("Labels");
  const automations = homeRows.filter({ hasText: /^Automations/ }).first();
  await automations.waitFor();
  if ((await automations.getAttribute("aria-expanded")) !== "true")
    await automations.locator(".monaco-tl-twistie").click();
  const group = homeRows.filter({ hasText: label }).first();
  await group.waitFor();
  if ((await group.getAttribute("aria-expanded")) !== "true")
    await group.locator(".monaco-tl-twistie").click();
  // The filename is only spoken. Skip the shortcut to the same file on top.
  await page
    .getByRole("treeitem", {
      name: /^Browser smoke, automation, (?!.*Recently opened).*browser_smoke\.yaml/,
    })
    .first()
    .waitFor();
  await groupBy("Categories");
  await group.waitFor({ state: "hidden" });
  console.log("Verified label grouping and restored category folders");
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
  await checkBlueprint(page, home);
  await command("Open Automation");
  await matches.first().click();
  const lines = page.locator(".monaco-editor .view-line:visible");
  await lines.filter({ hasText: "Updated" }).first().click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("LocalEdit");
  const edit = lines.filter({ hasText: "LocalEdit" }).first();
  await edit.waitFor();
  await home.removeAutomation();
  await status("No longer editable");
  await edit.waitFor();
  await page
    .locator(".statusbar-item")
    .filter({ hasText: "No longer editable" })
    .first()
    .click();
  await status("Save to Test Home");
  await lines.filter({ hasText: "Browser smoke copy" }).first().waitFor();
  await lines.filter({ hasText: "initial_state: false" }).first().waitFor();
  await edit.waitFor();
  await assert.rejects(home.read("Automation"), /404/);
  console.log("Verified local copy after external deletion");
  await command("Open Script");
  const movie = picker
    .locator(".monaco-list-row:visible")
    .filter({ hasText: "Movie night" })
    .first();
  await movie.click();
  await lines.filter({ hasText: "alias: Movie night" }).first().waitFor();
  await command("Pin in Home");
  async function checkPin() {
    await command("Open Script");
    await picker.locator("input").first().fill("script.movie_night");
    await movie.filter({ hasText: "Pinned" }).waitFor();
    await page.keyboard.press("Escape");
    await picker.waitFor({ state: "hidden" });
  }
  await checkPin();
  console.log("Pinned Movie night before signing out");
  let revocations = 0;
  function countRevocations(request) {
    if (
      request.url() === home.url + "/auth/revoke" &&
      request.method() === "POST"
    )
      revocations++;
  }
  page.context().on("request", countRevocations);
  const dialog = page
    .locator(".monaco-dialog-box:visible")
    .filter({ hasText: "Sign out with unpublished drafts?" });
  const button = (name) => dialog.getByRole("button", { name, exact: true });
  async function signOut() {
    await command("Sign Out");
    await picker
      .locator(".monaco-list-row")
      .filter({ hasText: home.url })
      .first()
      .click();
    for (const name of ["Review Drafts", "Sign Out", "Cancel"])
      await button(name).waitFor();
    assert.equal(revocations, 0);
  }

  await signOut();
  await button("Review Drafts").click();
  await dialog.waitFor({ state: "hidden" });
  await picker
    .getByText("Local Drafts · " + new URL(home.url).host, { exact: true })
    .waitFor();
  await picker.locator("input").first().fill("Browser smoke copy");
  await picker
    .locator(".monaco-list-row.focused:visible")
    .filter({ hasText: "Browser smoke copy" })
    .filter({ hasText: "New automation" })
    .waitFor();
  await page.keyboard.press("Enter");
  await picker.waitFor({ state: "hidden" });
  await lines.filter({ hasText: "Browser smoke copy" }).first().waitFor();
  await edit.waitFor();
  await status("Test Home");
  await checkPin();
  await signOut();
  await Promise.all([responseFor("/auth/revoke"), button("Sign Out").click()]);
  await status("Spook: Disconnected");
  assert.equal(revocations, 1);
  await signIn();
  await picker
    .getByText(/Open Item · Test Home/)
    .first()
    .waitFor();
  await picker.locator("input").first().fill("script.movie_night");
  await movie.waitFor();
  assert.ok(!(await movie.textContent()).includes("Pinned"));
  await page.keyboard.press("Escape");
  console.log(
    "Review kept the script pin and signing out cleared it on the next login",
  );
  // Keep the sidebar check outside editor and subscription assertions.
  await checkSidebarKeyboard(page, command, picker);
  await focusSidebarViews(page);
  await command("Sign Out");
  await picker
    .locator(".monaco-list-row")
    .filter({ hasText: home.url })
    .first()
    .click();
  await Promise.all([responseFor("/auth/revoke"), button("Sign Out").click()]);
  await status("Spook: Disconnected");
  page.context().off("request", countRevocations);
  assert.equal(revocations, 2);
  console.log(
    "Spook web Home Assistant login, edit, save, reopen and sign-out passed",
  );
});
