/**
 * What the shots of more than one home are made with: Spook's own words, the
 * dialogs of Home Assistant, and Spook's helpers.
 *
 * Nothing here looks for English words: labels come from the frontend's own
 * translations, Spook's text from Spook's, and the names of the home from
 * seed/names, all in the language of the run.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";
import { names } from "./names";
import type { Shot } from "./shot";

const here = dirname(fileURLToPath(import.meta.url));

/** The name of something in the home, like `area.attic`, in a language. */
export type Name = (path: string) => string;

/** Spook's own translations, in the language of the run. */
export function spook(language: string) {
  const file = join(
    here,
    "..",
    "..",
    "custom_components",
    "spook",
    "translations",
    `${language}.json`,
  );
  return JSON.parse(readFileSync(file, "utf-8"));
}

/** A label of the frontend, in the language it is showing. */
export function localize(page: Page, key: string): Promise<string> {
  return page.evaluate(
    (key) =>
      (document.querySelector("home-assistant") as any).hass.localize(key),
    key,
  );
}

/** Ring the thing the steps on the page tell you to select. */
export async function highlight(locator: Locator): Promise<void> {
  await locator.evaluate((element) => {
    element.style.outline = "3px solid #00b8c4";
    element.style.outlineOffset = "-3px";
    element.style.borderRadius = "8px";
  });
}

/**
 * Open the dialog a button opens, and search it for Spook's ghost. These
 * dialogs put the cursor in their search field themselves, so typing is
 * enough, the same as it is for a person.
 */
export async function searchForTheGhost(page: Page, button: string) {
  await page
    .getByRole("button", { name: await localize(page, button), exact: true })
    .click();
  await page.getByRole("dialog").waitFor();
  await page.waitForTimeout(300);
  await page.keyboard.type("👻");
}

/** What a search for the ghost turns up in a picker. */
export function spookOptions(page: Page): Locator {
  return page.getByRole("option", { name: /👻/ });
}

/** One of Spook's helpers, being set up, at its first step. */
export async function startHelper(
  page: Page,
  language: string,
  helper: string,
) {
  await searchForTheGhost(page, "ui.panel.config.helpers.picker.create_helper");

  // The helper is listed by its translated name, like "Omgekeerd 👻".
  const title: string = helperTranslations(helper, language).title;
  await spookOptions(page)
    .filter({ hasText: title.replace("👻", "").trim() })
    .click();
  await page.locator("dialog-data-entry-flow").getByRole("dialog").waitFor();
  await page.waitForTimeout(500);
}

/**
 * One of Spook's helpers that sets up in one step, its form filled in the
 * way the steps on its page say. Named after the helper, like
 * `helper-calibration`.
 */
export function helperForm(
  helper: string,
  data: (name: Name) => Record<string, unknown>,
): Shot {
  return {
    name: `helper-${helper.replace(/^spook_/, "").replace(/_/g, "-")}`,
    path: "/config/helpers",
    async prepare(page, language) {
      await startHelper(page, language, helper);
      const form = page.locator("dialog-data-entry-flow step-flow-form");
      await form.locator("ha-form").waitFor();

      // What a person would have typed and picked, handed to the form the
      // way its fields hand it over.
      await form.evaluate(
        (element: any, data) => {
          element._stepData = { ...element._stepData, ...data };
        },
        data(names(language).name),
      );
      await page.waitForTimeout(500);
    },
    target: flowDialog,
    cutout: true,
    // The longest form still fits without a scroll bar.
    viewport: { width: 1280, height: 1500 },
  };
}

/** The helper of an integration's setup or options flow, as a dialog. */
export function flowDialog(page: Page): Locator {
  return page.locator("dialog-data-entry-flow").getByRole("dialog");
}

/** Spook's helpers' own translations, in the language of the run. */
export function helperTranslations(helper: string, language: string) {
  const file = join(
    here,
    "..",
    "..",
    "custom_components",
    "spook",
    "integrations",
    helper,
    "translations",
    `${language}.json`,
  );
  return JSON.parse(readFileSync(file, "utf-8"));
}

/** What Spook's panel shows: it runs in an iframe of its own. */
export function spookPanel(page: Page) {
  return page.locator("ha-panel-custom iframe").contentFrame();
}

/** Open the dialog of an entity, the way a tile on a dashboard does. */
export async function openEntity(
  page: Page,
  entityId: string,
): Promise<Locator> {
  await page.evaluate(
    (entityId) =>
      document.querySelector("home-assistant")!.dispatchEvent(
        new CustomEvent("hass-more-info", {
          detail: { entityId },
          bubbles: true,
          composed: true,
        }),
      ),
    entityId,
  );
  const dialog = page.locator("ha-more-info-dialog");
  await dialog.getByRole("dialog").waitFor();
  return dialog;
}
