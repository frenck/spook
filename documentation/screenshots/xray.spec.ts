/**
 * The X-ray screenshots on the website, one test per shot, from the X-ray
 * home (xray-home.ts).
 *
 * Each runs in light and in dark, like the shots in shots.spec.ts. A shot is
 * X-ray's own panel, without Home Assistant's sidebar around it, in a window
 * the size the website shows it at: the text in it stays readable next to
 * the text of the page. The one exception is the tour of Spook's panel, which
 * shows the X-ray tab the way a person finds it: with the sidebar.
 */
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  expect,
  test as base,
  type FrameLocator,
  type Page,
} from "@playwright/test";
import sharp from "sharp";
import {
  checkStillInTheHour,
  checkTheLog,
  readXrayState,
  type XrayState,
} from "./xray-home";

const here = dirname(fileURLToPath(import.meta.url));
const output = join(here, "..", "public", "images", "screenshots");

type Locator = ReturnType<FrameLocator["locator"]>;

interface Shot {
  name: string;
  // X-ray's address, with the lens and what else it looks at.
  path: string | ((state: XrayState) => string);
  // What to wait for in the panel, once it drew the home.
  ready: (panel: FrameLocator) => Locator;
  viewport: { width: number; height: number };
  // What the shot starts at, when that is further down the page.
  top?: (panel: FrameLocator) => Locator;
  // What a person does on the page first, like typing in the search field.
  act?: (panel: FrameLocator) => Promise<void>;
  // What the page must say before the shot is saved, like a number another
  // shot shows too.
  says?: (panel: FrameLocator) => Promise<void>;
  // The whole window with Home Assistant's sidebar, not X-ray's panel alone.
  sidebar?: boolean;
}

// The clock of the browser is the home's: the setup picks a time zone in
// which the shots are taken a little after one in the afternoon. Read once
// the setup ran, so per test, not in the config.
const test = base.extend({
  timezoneId: async ({}, use) => {
    await use(readXrayState().timeZone);
  },
});

// The prose column of the website is about 610 pixels wide on a desktop.
// From 1024 pixels on, X-ray keeps the picture and the column next to it side
// by side. At 1100 the house of the X-ray home gets two rooms in a row, and
// its three floors fit: the text lands at a bit over half its size, still
// readable next to the text of the page.
const WINDOW = { width: 1100, height: 1150 };

// The page of a device, from what is on it down to its block of power: the
// end of the page. Lower, and the shot starts halfway the picture above
// them; higher, and the button under What I know is cut in half.
const DEVICE_WINDOW = { width: 1100, height: 830 };

// A phone, at the scale of the other shots.
const PHONE = { width: 390, height: 844 };

// What a room uses now, as Energy Now shows it on the whole home and the
// page of the room on its own: both pictures are on the website, so they
// must not disagree.
const ROOM_NOW = {
  kitchen: "at least 1.03 kW",
  meter_cupboard: "at least 1.32 kW",
};

/** Fail when a block of the page does not say what a room uses now. */
async function saysNow(block: Locator, room: keyof typeof ROOM_NOW) {
  const said = (await block.first().innerText()).replace(/\s+/g, " ").trim();
  // The tile puts the unit against the number, the room's page a space
  // between: only the words and the number count.
  const bare = (text: string) => text.replace(/\s+/g, "");
  if (!bare(said).startsWith(bare(ROOM_NOW[room]))) {
    throw new Error(`${room} says "${said}", not "${ROOM_NOW[room]}"`);
  }
}

const shots: Shot[] = [
  {
    // The X-ray tab of Spook's panel, for the tour of the panel.
    name: "panel-guide-xray",
    path: "/spook/xray",
    ready: (panel) => panel.locator("[data-xray-rooms-frame]"),
    viewport: { width: 1280, height: 800 },
    sidebar: true,
  },
  {
    // Problems: what wants a look, and where.
    name: "panel-xray-problems",
    path: "/xray?lens=problems",
    ready: (panel) => panel.locator("[data-xray-look-frame]"),
    viewport: WINDOW,
  },
  {
    // Connections: how the home talks, network by network.
    name: "panel-xray-connections",
    path: "/xray?lens=connections",
    ready: (panel) => panel.locator("[data-xray-connections-frame]"),
    viewport: WINDOW,
  },
  {
    // Energy, on Now: what each room uses right now.
    name: "panel-xray-energy-now",
    path: "/xray?lens=energy",
    ready: (panel) => panel.locator("[data-xray-energy-frame]"),
    viewport: WINDOW,
    says: async (panel) => {
      for (const room of Object.keys(ROOM_NOW) as (keyof typeof ROOM_NOW)[]) {
        await saysNow(
          panel.locator(
            `[data-xray-energy-room="${room}"] [data-xray-energy-value]`,
          ),
          room,
        );
      }
    },
  },
  {
    // Energy, on Today: what each room used since midnight.
    name: "panel-xray-energy-today",
    path: "/xray?lens=energy&energy=today",
    ready: (panel) => panel.locator("[data-xray-energy-frame]"),
    viewport: WINDOW,
  },
  {
    // Energy, on Always on: what never goes off.
    name: "panel-xray-energy-always-on",
    path: "/xray?lens=energy&energy=always_on",
    ready: (panel) => panel.locator("[data-xray-always-on-frame]"),
    viewport: WINDOW,
  },
  {
    // Energy on one floor, Now: its rooms, and what they add up to. Its
    // rooms say what they say on the whole home.
    name: "panel-xray-energy-floor",
    path: "/xray/floor/ground_floor?lens=energy",
    ready: (panel) => panel.locator("[data-xray-energy-frame]"),
    // One floor needs less height than the whole home.
    viewport: { width: 1100, height: 760 },
    says: async (panel) => {
      for (const room of Object.keys(ROOM_NOW) as (keyof typeof ROOM_NOW)[]) {
        await saysNow(
          panel.locator(
            `[data-xray-energy-room="${room}"] [data-xray-energy-value]`,
          ),
          room,
        );
      }
    },
  },
  {
    // Rooms on one floor: its rooms alone, a square for every device, and
    // beside them the floor's own numbers.
    name: "panel-xray-rooms-floor",
    path: "/xray/floor/ground_floor",
    ready: (panel) => panel.locator("[data-xray-rooms-frame]"),
    // One floor needs less height than the whole home.
    viewport: { width: 1100, height: 760 },
  },
  {
    // Problems on one floor: what wants a look in its rooms, and beside
    // them the same by why.
    name: "panel-xray-problems-floor",
    path: "/xray/floor/ground_floor?lens=problems",
    ready: (panel) => panel.locator("[data-xray-look-frame]"),
    viewport: { width: 1100, height: 760 },
  },
  {
    // One room on Always on: the Meter cupboard, where a part is missing.
    // One room needs less height than the whole home.
    name: "panel-xray-energy-always-on-room",
    path: "/xray/area/meter_cupboard?lens=energy&energy=always_on",
    ready: (panel) => panel.locator("[data-xray-always-on-device]"),
    viewport: { width: 1100, height: 850 },
  },
  {
    // The page of a device that measures, from what is on it down to its
    // block of power: a wash going on.
    name: "panel-xray-device-power",
    path: (state) => `/xray/device/${state.devices.washingMachine}`,
    ready: (panel) => panel.locator("[data-xray-power-bars]"),
    viewport: DEVICE_WINDOW,
    top: (panel) => panel.locator("[data-xray-focus-entities]"),
  },
  {
    // The same block of a device that is always on.
    name: "panel-xray-device-always-on",
    path: (state) => `/xray/device/${state.devices.homelab}`,
    ready: (panel) => panel.locator("[data-xray-focus-always-on-week]"),
    viewport: DEVICE_WINDOW,
    top: (panel) => panel.locator("[data-xray-focus-entities]"),
  },
  {
    // A hub: the Hue Bridge, and the lamps that go through it, by room.
    name: "panel-xray-device-hub",
    path: (state) => `/xray/device/${state.devices.hueBridge}`,
    ready: (panel) => panel.locator("[data-xray-focus-entities]"),
    // The whole page: the way home of the bridge, below it a card per room
    // of what connects through it, and next to it who sees the bridge.
    // Tall enough that the column on the right ends on its buttons.
    viewport: { width: 1100, height: 1570 },
  },
  {
    // A Z-Wave sensor whose last message did not get there: the way last
    // tried, not a way that works.
    name: "panel-xray-device-route-tried",
    path: (state) => `/xray/device/${state.devices.shedDoorSensor}`,
    ready: (panel) => panel.locator("[data-xray-focus-route]"),
    // Four stops and three hops: narrow enough that the stick scrolls out
    // of view on the left, and More to the left says so.
    viewport: { width: 1100, height: 830 },
  },
  {
    // Inside a room, with one device open.
    name: "panel-xray-room-device",
    path: (state) =>
      `/xray/area/living_room?device=${state.devices.livingRoomClimate}`,
    ready: (panel) => panel.locator("[data-xray-focus-device]"),
    // Tall enough that the card ends above the legend.
    viewport: { width: 1100, height: 1100 },
  },
  {
    // The devices without a room, by the integration they come from.
    name: "panel-xray-no-room",
    path: "/xray/no-room",
    ready: (panel) => panel.locator("[data-xray-no-room-group]"),
    // Ends just under the way to the areas of Home Assistant.
    viewport: { width: 1100, height: 620 },
  },
  {
    // Searching the home for its lamps.
    name: "panel-xray-search",
    path: "/xray",
    ready: (panel) => panel.locator("[data-xray-search-field]"),
    viewport: DEVICE_WINDOW,
    act: async (panel) => {
      await panel.locator("[data-xray-search-field]").fill("lamp");
      await panel.locator("[data-xray-search-option]").first().waitFor();
    },
  },
  {
    // The whole home, the way X-ray opens.
    name: "panel-xray",
    path: "/xray",
    ready: (panel) => panel.locator("[data-xray-rooms-frame]"),
    viewport: WINDOW,
  },
  {
    // The home as a list, with the Living Room open.
    name: "panel-xray-list",
    path: "/xray?view=list",
    ready: (panel) => panel.locator("[data-xray-list]"),
    viewport: DEVICE_WINDOW,
    act: async (panel) => {
      // Its chevron: the name itself steps into the room.
      await panel
        .locator('[data-key="area:living_room"] > .xray-row [data-xray-toggle]')
        .click();
    },
  },
  {
    // The same list on a phone, where X-ray opens as a list.
    name: "panel-xray-list-phone",
    path: "/xray?view=list",
    ready: (panel) => panel.locator("[data-xray-list]"),
    viewport: PHONE,
  },
  {
    // The weakest ways in of the home, as a list.
    name: "panel-xray-connections-list",
    path: "/xray?lens=connections&view=list",
    ready: (panel) => panel.locator("[data-xray-weak]"),
    viewport: DEVICE_WINDOW,
  },
  {
    // The whole ground floor through Connections. It is wider than any
    // window at the size X-ray opens it: zoomed out to show it whole, until
    // no More to the left or right is left.
    name: "panel-xray-connections-floor",
    path: "/xray/floor/ground_floor?lens=connections",
    ready: (panel) => panel.locator("[data-xray-frame-zoom]"),
    viewport: { width: 1600, height: 1000 },
    act: async (panel) => {
      const zoomOut = panel.locator("[data-xray-frame-zoom] button").nth(1);
      const more = panel.locator(
        "[data-xray-floor-more-left], [data-xray-floor-more-right]",
      );
      for (let click = 0; click < 6 && (await more.count()) > 0; click++) {
        await zoomOut.click();
        // The zoom glides: More is counted once it settled.
        await new Promise((resolve) => setTimeout(resolve, 600));
      }
    },
    // Whole: nothing more on either side.
    says: async (panel) => {
      await expect(
        panel.locator(
          "[data-xray-floor-more-left], [data-xray-floor-more-right]",
        ),
      ).toHaveCount(0);
    },
  },
  {
    // The same floor the way X-ray opens it: at the end where Home
    // Assistant is, and the rest a step to the left.
    name: "panel-xray-connections-floor-more",
    path: "/xray/floor/ground_floor?lens=connections",
    ready: (panel) => panel.locator("[data-xray-frame-zoom]"),
    viewport: { width: 1280, height: 830 },
  },
  {
    // One room through Connections: the Hallway, and what leaves it.
    name: "panel-xray-connections-room",
    path: "/xray/area/hallway?lens=connections",
    ready: (panel) => panel.locator("[data-xray-frame-zoom]"),
    viewport: DEVICE_WINDOW,
  },
  {
    // The way home of a climate sensor, as Zigbee measured it.
    name: "panel-xray-device",
    path: (state) => `/xray/device/${state.devices.livingRoomClimate}`,
    ready: (panel) => panel.locator("[data-xray-focus-route]"),
    // Wide enough for Home Assistant at the start of the way, high enough
    // for the entities under it.
    viewport: { width: 1280, height: 850 },
  },
  {
    // The same, on a phone: the way from the top down, ending above What
    // Home Assistant says.
    name: "panel-xray-device-phone",
    path: (state) => `/xray/device/${state.devices.livingRoomClimate}`,
    ready: (panel) => panel.locator("[data-xray-focus-route]"),
    viewport: { width: 390, height: 1010 },
  },
  {
    // A sensor with a weak way home: four hops, two of them weak.
    name: "panel-xray-device-route",
    path: (state) => `/xray/device/${state.devices.mailboxSensor}`,
    ready: (panel) => panel.locator("[data-xray-focus-route]"),
    // Six stops: at 1440, Home Assistant at the start still shows. High
    // enough for both buttons under What I know.
    viewport: { width: 1440, height: 920 },
  },
  {
    // The same way on a phone, every stop of it.
    name: "panel-xray-device-route-phone",
    path: (state) => `/xray/device/${state.devices.mailboxSensor}`,
    ready: (panel) => panel.locator("[data-xray-focus-route]"),
    viewport: { width: 390, height: 1190 },
  },
  {
    // An access point: its way home by cable, and what is on it.
    name: "panel-xray-device-access-point",
    path: (state) => `/xray/device/${state.devices.hallwayAccessPoint}`,
    ready: (panel) => panel.locator("[data-xray-focus-route]"),
    viewport: { width: 1100, height: 950 },
  },
  {
    // A way home by cable, on a phone.
    name: "panel-xray-device-route-cable-phone",
    path: (state) => `/xray/device/${state.devices.television}`,
    ready: (panel) => panel.locator("[data-xray-focus-route]"),
    // Ends above What Home Assistant says, not on its heading.
    viewport: { width: 390, height: 805 },
  },
  {
    // Inside the Kitchen through Energy, Now.
    name: "panel-xray-energy-room",
    path: "/xray/area/kitchen?lens=energy",
    ready: (panel) => panel.locator("[data-xray-energy-room-total]"),
    viewport: { width: 1100, height: 1000 },
    says: (panel) =>
      saysNow(panel.locator("[data-xray-energy-room-total]"), "kitchen"),
  },
  {
    // The Meter cupboard through Energy, Now: where the energy comes from.
    name: "panel-xray-energy-room-meter",
    path: "/xray/area/meter_cupboard?lens=energy",
    ready: (panel) => panel.locator("[data-xray-energy-room-total]"),
    viewport: { width: 1100, height: 830 },
    says: (panel) =>
      saysNow(panel.locator("[data-xray-energy-room-total]"), "meter_cupboard"),
  },
];

/**
 * Scroll the panel so a block starts at the top of the shot, below X-ray's
 * bar, with the gap the page has between its blocks.
 */
async function startAt(block: Locator): Promise<void> {
  await block.first().evaluate((element) => {
    let scroller = element.parentElement;
    while (scroller && scroller.scrollHeight <= scroller.clientHeight) {
      scroller = scroller.parentElement;
    }
    if (!scroller) {
      throw new Error("Nothing scrolls around the block");
    }
    const gap = 16;
    const offset = () =>
      element.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top;
    scroller.scrollTop += offset() - gap;

    // The page ends before the block reaches the top: the shot would start
    // halfway whatever is above it. The window is too high for this page.
    if (Math.abs(offset() - gap) > 2) {
      throw new Error(`The block stops ${Math.round(offset())} pixels down`);
    }
  });
  await block.page().waitForTimeout(500);
}

/**
 * Wait for Home Assistant's frontend in the language and the look of the
 * project. Now and then it draws the page without ever getting its themes,
 * and X-ray, not knowing its look, comes out dark in a light shot. One
 * reload fixes that; a shot that still has no themes fails, rather than
 * being saved in the wrong look.
 */
async function waitForHomeAssistant(
  page: Page,
  language: string,
  dark: boolean,
): Promise<void> {
  const ready = () =>
    page
      .waitForFunction(
        ({ language, dark }) => {
          const hass = (document.querySelector("home-assistant") as any)?.hass;
          return (
            hass?.connected &&
            hass.localize &&
            hass.language === language &&
            hass.themes?.darkMode === dark
          );
        },
        { language, dark },
        { timeout: 15_000 },
      )
      .then(
        () => true,
        () => false,
      );

  if (await ready()) {
    return;
  }
  await page.reload();
  if (!(await ready())) {
    const seen = await page.evaluate(() => {
      const hass = (document.querySelector("home-assistant") as any)?.hass;
      return { language: hass?.language, dark: hass?.themes?.darkMode };
    });
    throw new Error(
      `Home Assistant is not ready as asked: ${JSON.stringify(seen)}`,
    );
  }
}

/** X-ray's panel: it runs in an iframe of its own. */
function xray(page: Page): FrameLocator {
  return page.locator("ha-panel-custom iframe").contentFrame();
}

test.beforeEach(async ({ context }, testInfo) => {
  const { language, theme } = testInfo.project.metadata;
  const { tokens } = readXrayState();
  // Home Assistant's sidebar hidden, so the shot is X-ray's panel alone,
  // unless the shot asks for the whole window.
  const sidebar = shots.find((shot) => shot.name === testInfo.title)?.sidebar
    ? "docked"
    : "always_hidden";

  // What the frontend would have stored after logging in and picking a
  // theme and a language in the profile, like in shots.spec.ts.
  await context.addInitScript(
    ({ tokens, language, dark, sidebar }) => {
      localStorage.setItem("hassTokens", JSON.stringify(tokens));
      localStorage.setItem(
        "selectedTheme",
        JSON.stringify({ theme: "default", dark }),
      );
      localStorage.setItem("selectedLanguage", JSON.stringify(language));
      localStorage.setItem("dockedSidebar", JSON.stringify(sidebar));
    },
    { tokens, language, dark: theme === "dark", sidebar },
  );
});

// A page can look fine while a reader behind it failed: the log says so.
test.afterAll(async () => {
  await checkTheLog(readXrayState().tokens.access_token);
});

for (const shot of shots) {
  test(shot.name, async ({ page }, testInfo) => {
    const { language, theme } = testInfo.project.metadata;

    await page.setViewportSize(shot.viewport);
    const path =
      typeof shot.path === "string" ? shot.path : shot.path(readXrayState());
    await page.goto(path);
    await waitForHomeAssistant(page, language, theme === "dark");
    await shot.ready(xray(page)).first().waitFor();
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => document.fonts.ready);

    // No hover effect on whatever the mouse last touched, and a moment for
    // the picture to settle: X-ray lays the house out once it measured it.
    await page.mouse.move(0, 0);
    await page.waitForTimeout(2_000);
    if (shot.top) {
      await startAt(shot.top(xray(page)));
    }
    if (shot.act) {
      await shot.act(xray(page));
      await page.waitForTimeout(1_000);
    }
    await shot.says?.(xray(page));
    // The icons people gave their rooms come from Home Assistant once the
    // page is there: never a shot with an empty box where one goes.
    await expect(xray(page).locator("[data-icon-loading]")).toHaveCount(0);

    const clip = shot.sidebar
      ? undefined
      : await page.locator("ha-panel-custom iframe").boundingBox();
    if (clip === null) {
      throw new Error("X-ray's panel is not on the page");
    }
    const picture = await page.screenshot({
      clip,
      animations: "disabled",
      caret: "hide",
    });
    // Taken in the hour the home started in, or not saved at all.
    checkStillInTheHour(readXrayState().hourEnds);

    // Lossless WebP, like every other shot.
    const folder = join(output, language, theme);
    mkdirSync(folder, { recursive: true });
    await sharp(picture)
      .webp({ lossless: true, effort: 6 })
      .toFile(join(folder, `${shot.name}.webp`));
  });
}
