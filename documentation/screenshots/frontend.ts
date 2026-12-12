/** Home Assistant's frontend, opened the way a shot needs it. */
import type { Page } from "@playwright/test";

/** What a shot looks like: the language, the theme, and light or dark. */
export interface Look {
  language: string;
  theme: string;
  dark: boolean;
}

/**
 * Open a page and wait until Home Assistant has fully drawn it, in the
 * language and the theme of the shot.
 *
 * Now and then the frontend draws the page without ever getting its themes:
 * a Spook shot then comes out in Home Assistant's own colours, and X-ray
 * comes out dark in a light one. One reload fixes that. A page that still
 * has another look fails, rather than being saved in the wrong one.
 */
export async function openPage(
  page: Page,
  path: string,
  look: Look,
): Promise<void> {
  await page.goto(path);
  if (!(await looksAsAsked(page, look, 6_000))) {
    await page.reload();
    if (!(await looksAsAsked(page, look, 30_000))) {
      throw new Error(
        `Home Assistant is not ready as asked: ${JSON.stringify(await lookOf(page))}`,
      );
    }
  }
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
}

function looksAsAsked(
  page: Page,
  look: Look,
  timeout: number,
): Promise<boolean> {
  return page
    .waitForFunction(
      ({ language, theme, dark }) => {
        const hass = (document.querySelector("home-assistant") as any)?.hass;
        // The frontend keeps the name of a theme it does not have, and draws
        // its own colors. Only its own look has no definition.
        const definition = hass?.themes?.themes[theme];
        const hasTheme = theme === "default" || Boolean(definition);
        // A theme with only a dark mode is dark in a light shot too.
        const modes = definition?.modes;
        const hasMode = !modes || (dark ? "dark" : "light") in modes;
        return (
          hass?.connected &&
          hass.localize &&
          hass.language === language &&
          hass.themes?.theme === theme &&
          hasTheme &&
          (!hasMode || hass.themes.darkMode === dark)
        );
      },
      look,
      { timeout },
    )
    .then(
      () => true,
      () => false,
    );
}

/** Open another page in the look the shot already has. */
export async function openAgain(page: Page, path: string): Promise<void> {
  await openPage(page, path, await lookOf(page));
}

function lookOf(page: Page): Promise<Look> {
  return page.evaluate(() => {
    const hass = (document.querySelector("home-assistant") as any)?.hass;
    return {
      language: hass?.language,
      theme: hass?.themes?.theme,
      dark: hass?.themes?.darkMode,
    };
  });
}
