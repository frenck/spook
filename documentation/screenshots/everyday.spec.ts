/**
 * The screenshots from the everyday home (everyday-home.ts): Spook's panel,
 * and what Spook brings to dashboards and helpers.
 */
import type { Locator, Page } from "@playwright/test";
import { action } from "./actions";
import {
  fillStep,
  flowDialog,
  helperForm,
  localize,
  openEntity,
  spookPanel,
  startHelper,
} from "./builders";
import { readEverydayState, SETPOINT } from "./everyday-home";
import { names } from "./names";
import { takeShots, type Shot } from "./shot";

// What Spook skips in the picture of his list. Nothing is wrong with any of
// these, so no other picture changes while they are on it.
const SKIPPED = [
  { kind: "entity", thing_id: "automation.morning_routine" },
  { kind: "area", thing_id: "office" },
  { kind: "dashboard", thing_id: "camera-wall" },
];

/** Put them on the list of what Spook skips, or take them off again. */
async function skip(page: Page, change: "add" | "remove") {
  await page.evaluate(
    async ({ change, skipped }) => {
      const { hass } = document.querySelector("home-assistant") as any;
      for (const thing of skipped) {
        await hass.callWS({ type: `spook/exclusions/${change}`, ...thing });
      }
    },
    { change, skipped: SKIPPED },
  );
}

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

/** The first camera on the wall. What has nothing to show is there, hidden. */
const aCamera = (page: Page) =>
  page.locator("hui-grid-section").filter({ visible: true }).first();

/** The camera wall, while some of the cameras see something. */
function cameraWall(name: string, cameras: string[], height: number): Shot {
  return {
    name,
    path: "/camera-wall",
    // Every shot of it has the cameras see something else.
    takesTurns: true,
    async prepare(page) {
      await act(page, "screenshots_cameras", "see", { cameras });
      await aCamera(page).waitFor();
      // The pictures come in one by one, and the activity fades in.
      await page.waitForTimeout(4_000);
    },
    restore: (page) => act(page, "screenshots_cameras", "see", { cameras: [] }),
    target: (page) => page.locator("hui-sections-view"),
    padding: 0,
    // As wide as the screen on a wall, to have all of it in one picture.
    viewport: { width: 1900, height },
  };
}

/** A card of Spook's and the badge that goes with it, above it. */
function cardWithBadge(name: string, view: string, element: string): Shot {
  return onDashboard(
    name,
    view,
    (page) => [
      page.locator("hui-view-badges").first(),
      page.locator("hui-grid-section").first(),
    ],
    {
      async prepare(page) {
        await page.locator(`${element}-card ha-card`).first().waitFor();
        await page.locator(`${element}-badge`).waitFor();
        await page.waitForTimeout(1_000);
      },
      viewport: { width: 620, height: 900 },
    },
  );
}

const dashboard: Shot[] = [
  onDashboard("automation-actions-feature", "automations", (page) =>
    page.locator("hui-grid-section").first(),
  ),
  onDashboard("action-buttons-feature", "buttons", (page) =>
    page.locator("hui-grid-section").first(),
  ),
  onDashboard("area-dimmer-feature", "dimmer", (page) =>
    page.locator("hui-grid-section").first(),
  ),
  onDashboard(
    "text-send-feature",
    "text",
    (page) => page.locator("hui-grid-section").first(),
    {
      async prepare(page, language) {
        await page
          .locator("spook-text-send-feature")
          .getByRole("textbox")
          .fill(names(language).name("examples.todo_item"));
        await page.waitForTimeout(500);
      },
    },
  ),
  onDashboard("state-badge", "state-badges", (page) => [
    page.locator("hui-view-badges").first(),
    page.locator("hui-grid-section").first(),
  ]),
  {
    ...onDashboard(
      "badges-card-editor",
      "living-room",
      (page) => page.locator("hui-dialog-edit-card").getByRole("dialog"),
      {
        async prepare(page) {
          await page.goto("/lovelace/living-room?edit=1");
          const card = page
            .locator("hui-card-edit-mode, hui-card-options")
            .filter({ has: page.locator("spook-badges-card") });
          await card.hover();
          await card.locator(".edit-overlay, .control").first().click();
          await page.locator("hui-card-element-editor").waitFor();
          await page.waitForTimeout(1_500);
        },
        padding: 0,
        cutout: true,
        viewport: { width: 1280, height: 1000 },
      },
    ),
  },
  cameraWall("camera-wall", ["front_door"], 1130),
  cameraWall("camera-wall-quiet", [], 800),
  {
    name: "camera-wall-editor",
    path: "/camera-wall",
    async prepare(page) {
      await aCamera(page).waitFor();
      // The pencil, last in the bar. It opens the form of the strategy.
      await page.locator("hui-root [slot=actionItems]").last().click();
      await page.locator("spook-camera-wall-editor ha-form").waitFor();
      await page.waitForTimeout(1_000);
    },
    target: (page) => page.getByRole("dialog"),
    cutout: true,
    viewport: { width: 1200, height: 1300 },
  },
  cardWithBadge("repairs-card", "repairs", "spook-repairs"),
  cardWithBadge("held-automations-card", "held", "spook-held-automations"),
  cardWithBadge("batteries-card", "batteries", "spook-batteries"),
  cardWithBadge(
    "unavailable-devices-card",
    "unavailable",
    "spook-unavailable-devices",
  ),
  cardWithBadge(
    "failed-integrations-card",
    "failed",
    "spook-failed-integrations",
  ),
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

/** The dialog of an entity, as it opens from a dashboard. */
function entityDialog(
  name: string,
  entityId: string,
  prepare: (page: Page, dialog: Locator) => Promise<void> = async () => {},
): Shot {
  return {
    name,
    path: "/config/entities",
    async prepare(page) {
      await prepare(page, await openEntity(page, entityId));
      await page.waitForTimeout(1_500);
    },
    target: (page) => page.locator("ha-more-info-dialog").getByRole("dialog"),
    cutout: true,
    viewport: { width: 1000, height: 1000 },
  };
}

/** Its details: the attributes, which the dialog itself does not show. */
async function openDetails(page: Page, dialog: Locator) {
  await dialog
    .getByRole("button", {
      name: await localize(page, "ui.dialogs.more_info_control.more_options"),
    })
    .or(
      dialog.locator(
        "ha-dropdown ha-icon-button, ha-button-menu ha-icon-button",
      ),
    )
    .last()
    .click();
  await page
    .getByRole("menuitem", {
      name: await localize(page, "ui.dialogs.more_info_control.details"),
      exact: true,
    })
    .click();
}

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
  // The copy of the lock: what it is, and nothing to turn.
  entityDialog("read-only-copy-entity", "binary_sensor.front_door_lock_copy"),
  entityDialog("count-sensor", "sensor.lights_on", openDetails),
  entityDialog("attribute-as-sensor-sensor", "sensor.living_room_setpoint"),
  {
    // Its second step: what the attribute is, and what it measures.
    ...helperForm("spook_attribute_as_sensor", (name) => ({
      name: name("everyday.setpoint"),
      entity_id: "climate.living_room_thermostat",
    })),
    name: "helper-attribute-as-sensor-attribute",
    async prepare(page, language) {
      const helper = "spook_attribute_as_sensor";
      await startHelper(page, language, helper);
      await fillStep(page, {
        name: names(language).name("everyday.setpoint"),
        entity_id: "climate.living_room_thermostat",
      });
      // The buttons are in the dialog for who looks, not in its HTML.
      await page
        .locator("dialog-data-entry-flow")
        .getByRole("button", {
          name: await localize(
            page,
            "ui.panel.config.integrations.config_flow.next",
          ),
        })
        .click();
      await page.waitForTimeout(1_500);
      await fillStep(page, SETPOINT);
    },
  },
  {
    // The options of Home Assistant's MCP server, with Spook's tools on.
    name: "assistants-mcp-server",
    path: "/config/integrations/integration/mcp_server",
    async prepare(page) {
      await page
        .getByRole("button", {
          name: await localize(
            page,
            "ui.panel.config.integrations.config_entry.configure",
          ),
        })
        .first()
        .click();
      await flowDialog(page).waitFor();
      await page.waitForTimeout(1_000);
    },
    target: flowDialog,
    cutout: true,
    viewport: { width: 1000, height: 1100 },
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
      // Below the fold of the window, for the last blocks of a page. In the
      // middle, so there is room around it.
      await found.evaluate((element) =>
        element.scrollIntoView({ block: "center" }),
      );
      await page.waitForTimeout(1_000);
    },
    target: (page) => spookPanel(page).locator(block).first(),
    padding: 16,
    viewport: { width: 1000, height: 1400 },
  });
}

// The actions of networks only this home has.
const actions: Shot[] = [
  action("zwave_js.rebuild_node_routes", { data: { area_id: "basement" } }),
  action("zwave_js.rebuild_routes", {
    data: { config_entry_id: { entry: "zwave_js" } },
  }),
  action("zwave_js.reinterview_node", { data: { area_id: "basement" } }),
  action("mqtt.clear_retained", {
    data: { topic: "zigbee2mqtt/old_sensor/#", dry_run: true },
  }),
];

const panel: Shot[] = [
  panelPage("panel-guide-home", "", "[data-happiness]"),
  panelPage("panel-guide-timeline", "home/timeline", "[data-timeline]"),
  panelPage("panel-guide-repairs", "repairs/findings", "[data-findings]"),
  panelPage("panel-findings-by-room", "repairs/things", "[data-thing]"),
  panelPage("panel-guide-checks", "repairs/checks", "[data-group]"),
  panelPage("panel-guide-tools", "tools/icons", "[data-icon]"),
  panelPage("panel-guide-sessions", "tools/sessions", "[data-user]"),
  panelPage("panel-guide-settings", "settings", "[data-jump]"),
  {
    ...panelPage(
      "panel-guide-skips",
      "settings?section=skipped",
      "[data-jump]",
    ),
    // A list with something on it says more than an empty one.
    takesTurns: true,
    async prepare(page) {
      await skip(page, "add");
      // The panel reads the list when it opens, so it has to open again.
      await page.reload();
      await spookPanel(page).locator("[data-jump]").first().waitFor();
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(2_000);
    },
    restore: (page) => skip(page, "remove"),
  },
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
  panelPage("panel-hero-ring", "", ".hero", {
    target: (page) => spookPanel(page).locator("body"),
    until: (page) => spookPanel(page).locator(".hero"),
    padding: 0,
    viewport: { width: 1280, height: 900 },
  }),
  {
    // The lens with something to look at, opened.
    ...panelBlock("panel-happiness-lens", "", "section:has([data-lens])"),
    async prepare(page) {
      const panel = spookPanel(page);
      await panel.locator("[data-lens=recoverable]").click();
      await panel.locator("[data-lens-detail]").waitFor();
      await panel.locator("[data-lens-detail]").scrollIntoViewIfNeeded();
      await page.waitForTimeout(1_000);
    },
  },
  panelBlock("panel-happiness-cheer", "", "[data-cheer]"),
  panelBlock("panel-discovery", "settings", "[data-discovery]"),
  panelBlock("panel-browser", "settings", "[data-section=browser]"),
];

takeShots(
  [...dashboard, ...helpers, ...actions, ...panel],
  () => readEverydayState().tokens,
);
