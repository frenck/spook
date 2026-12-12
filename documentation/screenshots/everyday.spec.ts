/**
 * The screenshots from the everyday home (everyday-home.ts): Spook's panel,
 * and what Spook brings to dashboards and helpers.
 */
import type { Locator, Page } from "@playwright/test";
import { helperForm, openEntity, spookPanel } from "./builders";
import { readEverydayState } from "./everyday-home";
import { takeShots, type Shot } from "./shot";

/** Ask Home Assistant to do something, as the person in the pictures. */
async function act(page: Page, domain: string, service: string, data: object) {
  await page.evaluate(
    ({ domain, service, data }) =>
      (document.querySelector("home-assistant") as any).hass.callService(
        domain,
        service,
        data,
      ),
    { domain, service, data },
  );
}

/**
 * Something Spook brings to a dashboard, on a view of the dashboard in
 * seed-everyday, in a window the size it has on a page.
 */
function onDashboard(
  name: string,
  view: string,
  target: (page: Page) => Locator | Locator[],
  more: Partial<Shot> = {},
): Shot {
  return {
    name,
    path: `/lovelace/${view}`,
    target,
    padding: 16,
    viewport: { width: 800, height: 900 },
    ...more,
  };
}

const dashboard: Shot[] = [
  onDashboard(
    "happiness-card",
    "happiness",
    (page) => page.locator("spook-happiness-card"),
    {
      prepare: (page) =>
        page.locator("spook-happiness-card ha-card").first().waitFor(),
    },
  ),
  onDashboard("badges-card", "living-room", (page) =>
    page.locator("hui-grid-section").first(),
  ),
  onDashboard(
    "timer-adjust-feature",
    "timers",
    (page) => page.locator("hui-grid-section").first(),
    {
      // Tea is running, pasta waits. The light and the dark shot start them
      // over, each in its own turn.
      takesTurns: true,
      async prepare(page) {
        await act(page, "timer", "start", {
          entity_id: "timer.pasta",
          duration: "00:01:38",
        });
        await act(page, "timer", "pause", { entity_id: "timer.pasta" });
        await act(page, "timer", "start", {
          entity_id: "timer.tea",
          duration: "00:03:52",
        });
        await page.waitForTimeout(1_500);
      },
    },
  ),
  onDashboard("time-set-feature", "times", (page) =>
    page.locator("hui-grid-section").first(),
  ),
  onDashboard(
    "template-badge",
    "windows",
    (page) => [
      page.locator("hui-view-badges").first(),
      page.locator("hui-grid-section").first(),
    ],
    {
      prepare: (page) => page.locator("spook-template-badge").nth(2).waitFor(),
    },
  ),
  onDashboard(
    "count-badge",
    "lights",
    (page) => [
      page.locator("hui-view-badges").first(),
      page.locator("hui-grid-section").first(),
      page.getByRole("dialog").first(),
    ],
    {
      async prepare(page) {
        await page.locator("spook-count-badge").click();
        await page.getByRole("dialog").first().waitFor();
        await page.waitForTimeout(800);
      },
      viewport: { width: 560, height: 620 },
    },
  ),
  {
    // The whole dashboard Spook makes by itself, without the sidebar.
    name: "spook-dashboard",
    path: "/spook-dashboard",
    target: (page) => [
      page.locator("hui-view-badges").first(),
      page.locator("hui-grid-section").first(),
      page.locator("hui-grid-section").nth(1),
      // The bottom row, as either of the two can be the longest.
      page.locator("hui-grid-section").nth(4),
      page.locator("hui-grid-section").nth(5),
    ],
    viewport: { width: 1280, height: 1500 },
    prepare: async (page) => {
      await page.locator("spook-happiness-card ha-card").first().waitFor();
      await page.waitForTimeout(1_500);
    },
  },
];

// The sensor, the lock and the device that come out of Spook's helpers.
const helpers: Shot[] = [
  helperForm("spook_count", (name) => ({
    name: name("everyday.living_room_lights_on"),
    target: { area_id: ["living_room"] },
    domains: ["light"],
    rule: "state",
    states: ["on"],
  })),
  {
    ...helperForm("spook_read_only", (name) => ({
      name: name("everyday.front_door"),
      entity_id: "lock.front_door",
    })),
    // The page calls it what the helper is called: a read-only copy.
    name: "helper-read-only-copy",
  },
  helperForm("spook_attribute_as_sensor", (name) => ({
    name: name("everyday.setpoint"),
    entity_id: "climate.living_room_thermostat",
  })),
  helperForm("spook_recurring_task", (name) => ({
    name: name("everyday.air_filter"),
    interval: 90,
    repeat: "after_done",
  })),
  {
    // The copy of the lock: what it is, and nothing to turn.
    name: "read-only-copy-entity",
    path: "/config/entities",
    async prepare(page) {
      await openEntity(page, "binary_sensor.front_door_lock_copy");
      await page.waitForTimeout(1_000);
    },
    target: (page) => page.locator("ha-more-info-dialog").getByRole("dialog"),
    cutout: true,
    viewport: { width: 1000, height: 1000 },
  },
  {
    name: "recurring-task-device",
    path: () => `/config/devices/device/${readEverydayState().airFilter}`,
    target: (page) => [
      page.locator("ha-config-device-page .column > *:visible").first(),
      page
        .locator("ha-config-device-page .column")
        .nth(1)
        .locator("ha-card")
        .last(),
      page
        .locator("ha-config-device-page .column")
        .nth(0)
        .locator("ha-card")
        .last(),
    ],
    padding: 16,
  },
];

/** A page of Spook's panel, with Home Assistant's sidebar next to it. */
function panelPage(
  name: string,
  path: string,
  ready: string,
  more: Partial<Shot> = {},
): Shot {
  return {
    name,
    path: `/spook/${path}`,
    prepare: async (page) => {
      await spookPanel(page).locator(ready).first().waitFor();
      await page.waitForTimeout(1_000);
    },
    viewport: { width: 1280, height: 800 },
    ...more,
  };
}

/** One block of a page of Spook's panel, on its own. */
function panelBlock(name: string, path: string, block: string): Shot {
  return panelPage(name, path, block, {
    prepare: async (page) => {
      const found = spookPanel(page).locator(block).first();
      await found.waitFor();
      // Below the fold of the window, for the last blocks of a page.
      await found.scrollIntoViewIfNeeded();
      await page.waitForTimeout(1_000);
    },
    target: (page) => spookPanel(page).locator(block).first(),
    padding: 16,
    viewport: { width: 1000, height: 1400 },
  });
}

const panel: Shot[] = [
  panelPage("panel-guide-home", "", "[data-happiness]"),
  panelPage("panel-guide-timeline", "home/timeline", "[data-timeline]"),
  panelPage("panel-guide-repairs", "repairs/findings", "[data-findings]"),
  panelPage("panel-guide-checks", "repairs/checks", "[data-group]"),
  panelPage("panel-guide-tools", "tools/icons", "[data-icon]"),
  panelPage("panel-guide-sessions", "tools/sessions", "[data-user]"),
  panelPage("panel-guide-settings", "settings", "[data-jump]"),
  panelPage("panel-guide-skips", "settings?section=skipped", "[data-jump]"),
  panelPage("panel-guide-sidebar", "settings?section=sidebar", "[data-jump]"),
  panelPage("panel-export", "tools/export", "[data-inventory]"),
  panelPage("panel-tools-phone", "tools/export", "[data-inventory]", {
    viewport: { width: 390, height: 844 },
  }),
  {
    // Wide enough for the ghost in its ring, next to the words.
    ...panelBlock("panel-happiness-overview", "", ".hero"),
    padding: 0,
    cutout: true,
    viewport: { width: 1280, height: 900 },
  },
  panelBlock("panel-happiness-cheer", "", "[data-cheer]"),
  panelBlock("panel-browser", "settings", "[data-section=browser]"),
  panelBlock("panel-sidebar-own-items", "settings", "[data-own-items]"),
];

takeShots(
  [...dashboard, ...helpers, ...panel],
  () => readEverydayState().tokens,
);
