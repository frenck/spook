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
 * Fill in the step of a setup flow that is open. With what a person would
 * have typed and picked, handed to the form the way its fields hand it over.
 */
export async function fillStep(page: Page, data: Record<string, unknown>) {
  const form = page.locator("dialog-data-entry-flow step-flow-form");
  await form.locator("ha-form").waitFor();
  await form.evaluate((element: any, data) => {
    element._stepData = { ...element._stepData, ...data };
  }, data);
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
      await fillStep(page, data(names(language).name));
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

/**
 * Spook's text for a repair, to find it on the page. Several repairs start
 * the same, like the unknown entities of an automation and of a script, so
 * naming what it is about finds the one meant.
 */
export function repairTitle(
  language: string,
  key: string,
  subject?: string,
): string {
  // A repair Weblate has not translated yet shows in English: Home Assistant
  // falls back to it, so the shot looks for the English title too.
  const issue = spook(language).issues[key] ?? spook("en").issues[key];
  const title: string = issue.title;
  if (subject) {
    return title.replace(/\{[^}]+\}/, subject);
  }

  // The longest part that is the same whatever it is about.
  const [longest] = title
    .split(/\{[^}]+\}/)
    .sort((one, other) => other.length - one.length);
  return longest!.trim();
}

/**
 * A repair Spook raised, opened. The subject is what it is
 * about, by its place in seed/names, like `script.goodnight`. Something
 * that is not just a name of the seed, like the address of a dashboard
 * resource, is handed as a function, which gets the names to look in. A
 * repair of which there is only ever one goes without.
 */
export function repair(
  name: string,
  key: string,
  subject?: string | ((name: (path: string) => string) => string),
): Shot {
  return {
    name: `repair-${name}`,
    path: "/config/repairs",
    async prepare(page, language) {
      const { name } = names(language);
      const about =
        typeof subject === "function"
          ? subject(name)
          : subject && name(subject);
      // The row is the button: the title inside it does not take a click.
      await page
        .getByRole("button", { name: repairTitle(language, key, about) })
        .first()
        .click();
      await page.getByRole("dialog").waitFor();
    },
    target: (page) => page.getByRole("dialog"),
    cutout: true,
  };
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
