/**
 * How a shot is taken: what one is, and the tests that take them.
 *
 * Each runs once for every language and theme in playwright.config.ts: it
 * opens a page, gets it into the state worth showing, and crops to what the
 * picture is about.
 */
import { mkdirSync, rmdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test, type Locator, type Page } from "@playwright/test";
import sharp from "sharp";
import { SCREENSHOTS } from "./files";
import { openPage } from "./frontend";
import { THEME, type Tokens } from "./home-assistant";
import { shareShots } from "./used";

const onShareCards = shareShots();

export interface Shot {
  name: string;
  // A page, or a function for one that is only known once Home Assistant
  // runs, like the page of a device.
  path: string | (() => string);
  prepare?: (page: Page, language: string) => Promise<void>;
  // What the picture is about: one element, or several to show together.
  // Without one, it is the whole window.
  target?: (page: Page, language: string) => Locator | Locator[];
  // Where the picture can stop, for a target that is mostly empty below.
  until?: (page: Page) => Locator;
  // How much of the page around the target stays in. A dialog looks good
  // with some of the dimmed page around it; part of a page has its own
  // whitespace, and a margin would only pull in the header next to it.
  padding?: number;
  // Cut a dialog or card out along its own rounded edge, with nothing of
  // Home Assistant around it, so the website can put it on a backdrop of its
  // own. Where `until` cuts it short, it fades out instead.
  cutout?: boolean;
  // A window of another size, for a page that stretches out on a wide
  // screen and would end up with tiny text in a picture on the site.
  viewport?: { width: number; height: number };
  // A theme to wear instead of the Spook theme, by its name in the theme
  // picker, or `default` for Home Assistant's own look. Only for a shot about
  // that theme. In light and in dark, like every shot.
  theme?: string;
  // The shot changes something in the home for its picture, or shows what
  // such a shot changes. These take turns, light and dark included, so no
  // picture catches the change of another one.
  takesTurns?: boolean;
  // What puts the home back after the picture, even when the shot failed.
  restore?: (page: Page, language: string) => Promise<void>;
  // The shot is about what a hover shows: the mouse stays where `prepare`
  // left it, instead of moving out of the way.
  hovers?: boolean;
}

// How much of the page around a target stays in the picture, by default.
const PADDING = 24;

// How far below `until` a cut-out keeps going, to fade out in.
const FADE = 48;

// Held by the shot whose turn it is, see `takesTurns`. A folder, as making
// one either works or fails, also between the workers of Playwright.
const TURN = join(import.meta.dirname, ".state", "turn");

async function takeTurn() {
  for (;;) {
    try {
      mkdirSync(TURN);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

/** The part of the window around a target, to crop the picture to. */
async function around(
  page: Page,
  target: Locator | Locator[],
  until: Locator | undefined,
  padding: number,
) {
  const window = page.viewportSize();
  const boxes = await Promise.all(
    [target].flat().map((locator) => locator.boundingBox()),
  );
  if (!window || boxes.some((box) => !box)) {
    throw new Error("Nothing to crop to: the target is not on the page");
  }

  // One box around everything the shot is about.
  const found = boxes as {
    x: number;
    y: number;
    width: number;
    height: number;
  }[];
  const x = Math.min(...found.map((box) => box.x));
  const y = Math.min(...found.map((box) => box.y));
  const box = {
    x,
    y,
    width: Math.max(...found.map((box) => box.x + box.width)) - x,
    height: Math.max(...found.map((box) => box.y + box.height)) - y,
  };

  let end = box.y + box.height + padding;
  let cut = false;
  if (until) {
    const stop = await until.boundingBox();
    // The fade needs room of its own, below what the shot is about.
    const room = Math.max(padding, FADE);
    if (stop && stop.y + stop.height + room < end) {
      end = stop.y + stop.height + room;
      cut = true;
    }
  }

  const left = Math.max(0, box.x - padding);
  const top = Math.max(0, box.y - padding);
  const right = Math.min(window.width, box.x + box.width + padding);
  const bottom = Math.min(window.height, end);
  return {
    clip: { x: left, y: top, width: right - left, height: bottom - top },
    cut,
  };
}

/**
 * Keep only what is inside the rounded edge of the target, and make the
 * rest transparent. A target cut short by `until` has no bottom edge in the
 * picture, so it fades out there instead of ending on a hard line.
 */
async function cutOut(
  picture: Buffer,
  radius: number,
  fade: number,
): Promise<Buffer> {
  const { width = 0, height = 0 } = await sharp(picture).metadata();
  const cut = fade > 0;

  // At a cut, the shape runs on below the picture: no rounded corners there.
  const shapeHeight = cut ? height + radius : height;
  const shape = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs>
      <linearGradient id="fade" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="${height}">
        <stop offset="0" stop-color="#fff"/>
        <stop offset="${(height - fade) / height}" stop-color="#fff"/>
        <stop offset="1" stop-color="#fff" stop-opacity="${cut ? 0 : 1}"/>
      </linearGradient>
    </defs>
    <rect width="${width}" height="${shapeHeight}" rx="${radius}" fill="url(#fade)"/>
  </svg>`;

  return sharp(picture)
    .ensureAlpha()
    .composite([{ input: Buffer.from(shape), blend: "dest-in" }])
    .toBuffer();
}

/** One shot, in one language and theme, written to its file. */
async function takePicture(
  shot: Shot,
  page: Page,
  language: string,
  theme: string,
) {
  if (shot.viewport) {
    await page.setViewportSize(shot.viewport);
  }
  const path = typeof shot.path === "function" ? shot.path() : shot.path;
  await openPage(page, path, {
    language,
    theme: shot.theme ?? THEME,
    dark: theme === "dark",
  });
  await shot.prepare?.(page, language);

  // The picture of the owner in the sidebar is a background, and those come in
  // after everything else.
  await page
    .locator("ha-sidebar ha-user-badge .picture")
    .evaluateAll((pictures) =>
      Promise.all(
        pictures.map(async (picture) => {
          const image = new Image();
          image.src = getComputedStyle(picture).backgroundImage.slice(5, -2);
          await image.decode();
        }),
      ),
    );

  // No hover effect on whatever the mouse last touched, and a moment for
  // ripples, toasts and lazy images to settle before the picture.
  if (!shot.hovers) {
    await page.mouse.move(0, 0);
  }
  await page.waitForTimeout(500);

  const crop = shot.target
    ? await around(
        page,
        shot.target(page, language),
        shot.until?.(page),
        shot.cutout ? 0 : (shot.padding ?? PADDING),
      )
    : undefined;
  let picture = await page.screenshot({
    clip: crop?.clip,
    animations: "disabled",
    caret: "hide",
  });

  if (shot.cutout && shot.target && crop) {
    const element = [shot.target(page, language)].flat()[0];
    const radius = await element.evaluate((node) =>
      parseFloat(getComputedStyle(node).borderTopLeftRadius),
    );
    const { width = 0 } = await sharp(picture).metadata();
    const scale = width / crop.clip.width;
    picture = await cutOut(
      picture,
      (radius || 0) * scale,
      crop.cut ? FADE * scale : 0,
    );
  }

  await savePicture(picture, language, theme, shot.name);
}

/** Write a picture where the website finds it. */
export async function savePicture(
  picture: Buffer,
  language: string,
  theme: string,
  name: string,
): Promise<void> {
  const folder = join(SCREENSHOTS, language, theme);
  mkdirSync(folder, { recursive: true });

  // AVIF, as there are thousands of them: half the size of lossless WebP,
  // and no difference to see. With the colors at full resolution (4:4:4), or
  // colored text and thin lines get a blur. It keeps the transparency of a
  // cut-out.
  await sharp(picture)
    .avif({ quality: 65, chromaSubsampling: "4:4:4" })
    .toFile(join(folder, `${name}.avif`));
  // The one from before the tool made AVIF.
  rmSync(join(folder, `${name}.webp`), { force: true });

  // What draws the share cards cannot read AVIF. It shows them 560 wide, so
  // this is twice that.
  if (theme === "dark" && onShareCards.has(name)) {
    const copies = join(SCREENSHOTS, language, "share");
    mkdirSync(copies, { recursive: true });
    await sharp(picture)
      .resize({ width: 1120, withoutEnlargement: true })
      .webp({ quality: 85, effort: 6, smartSubsample: true })
      .toFile(join(copies, `${name}.webp`));
  }
}

/**
 * Take these shots, one test each, named after the shot. The tokens are only
 * there once the setup ran, so they are read by each test.
 */
export function takeShots(shots: Shot[], readTokens: () => Tokens): void {
  test.beforeEach(async ({ context }, testInfo) => {
    const { language, theme } = testInfo.project.metadata;
    const tokens = readTokens();
    const shot = shots.find((candidate) => candidate.name === testInfo.title);

    // What the frontend would have stored after logging in and picking a
    // theme and a language in the profile. One script for all of it: the
    // order Playwright runs several in is not defined.
    await context.addInitScript(
      ({ tokens, language, name, dark }) => {
        localStorage.setItem("hassTokens", JSON.stringify(tokens));
        localStorage.setItem(
          "selectedTheme",
          JSON.stringify({ theme: name, dark }),
        );
        localStorage.setItem("selectedLanguage", JSON.stringify(language));
      },
      {
        tokens,
        language,
        name: shot?.theme ?? THEME,
        dark: theme === "dark",
      },
    );
  });

  for (const shot of shots) {
    test(shot.name, async ({ page }, testInfo) => {
      const { language, theme } = testInfo.project.metadata;

      if (shot.takesTurns) {
        // Waiting for its turn is not the shot being slow: room for the
        // others that take turns to go first.
        testInfo.setTimeout(testInfo.timeout * 4);
        await takeTurn();
      }
      try {
        await takePicture(shot, page, language, theme);
      } finally {
        try {
          await shot.restore?.(page, language);
        } finally {
          if (shot.takesTurns) {
            rmdirSync(TURN);
          }
        }
      }
    });
  }
}
