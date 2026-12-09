/**
 * The X-ray screenshots on the website, one test per shot, from the X-ray
 * home (xray-home.ts).
 *
 * Each runs in light and in dark, like the shots in shots.spec.ts. A shot is
 * X-ray's own panel, without Home Assistant's sidebar around it, in a window
 * the size the website shows it at: the text in it stays readable next to
 * the text of the page.
 */
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, type FrameLocator, type Page } from "@playwright/test";
import sharp from "sharp";
import { readXrayState } from "./xray-home";

const here = dirname(fileURLToPath(import.meta.url));
const output = join(here, "..", "public", "images", "screenshots");

interface Shot {
  name: string;
  // X-ray's address, with the lens and what else it looks at.
  path: string;
  // What to wait for in the panel, once it drew the home.
  ready: (panel: FrameLocator) => ReturnType<FrameLocator["locator"]>;
  viewport: { width: number; height: number };
}

// The prose column of the website is about 610 pixels wide on a desktop.
// From 1024 pixels on, X-ray keeps the picture and the column next to it side
// by side. At 1100 the house of the X-ray home gets two rooms in a row, and
// its three floors fit: the text lands at a bit over half its size, still
// readable next to the text of the page.
const WINDOW = { width: 1100, height: 1150 };

const shots: Shot[] = [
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
  },
];

/** X-ray's panel: it runs in an iframe of its own. */
function xray(page: Page): FrameLocator {
  return page.locator("ha-panel-custom iframe").contentFrame();
}

test.beforeEach(async ({ context }, testInfo) => {
  const { language, theme } = testInfo.project.metadata;
  const { tokens } = readXrayState();

  // What the frontend would have stored after logging in and picking a
  // theme and a language in the profile, like in shots.spec.ts.
  await context.addInitScript(
    ({ tokens, language, dark }) => {
      localStorage.setItem("hassTokens", JSON.stringify(tokens));
      localStorage.setItem(
        "selectedTheme",
        JSON.stringify({ theme: "default", dark }),
      );
      localStorage.setItem("selectedLanguage", JSON.stringify(language));
      // Home Assistant's sidebar hidden: the shot is X-ray's panel alone.
      localStorage.setItem("dockedSidebar", JSON.stringify("always_hidden"));
    },
    { tokens, language, dark: theme === "dark" },
  );
});

for (const shot of shots) {
  test(shot.name, async ({ page }, testInfo) => {
    const { language, theme } = testInfo.project.metadata;

    await page.setViewportSize(shot.viewport);
    await page.goto(shot.path);
    await page.waitForFunction((expected) => {
      const hass = (document.querySelector("home-assistant") as any)?.hass;
      return hass?.connected && hass.language === expected && hass.localize;
    }, language);
    await shot.ready(xray(page)).first().waitFor();
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => document.fonts.ready);

    // No hover effect on whatever the mouse last touched, and a moment for
    // the picture to settle: X-ray lays the house out once it measured it.
    await page.mouse.move(0, 0);
    await page.waitForTimeout(2_000);

    const clip = await page.locator("ha-panel-custom iframe").boundingBox();
    if (!clip) {
      throw new Error("X-ray's panel is not on the page");
    }
    const picture = await page.screenshot({
      clip,
      animations: "disabled",
      caret: "hide",
    });

    // Lossless WebP, like every other shot.
    const folder = join(output, language, theme);
    mkdirSync(folder, { recursive: true });
    await sharp(picture)
      .webp({ lossless: true, effort: 6 })
      .toFile(join(folder, `${shot.name}.webp`));
  });
}
