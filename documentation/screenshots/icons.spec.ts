/**
 * The pictures of icons: Spook's on a dashboard, and the Icons page of his
 * panel, with somebody's own in it. From the broken home, as it has a file in
 * spook/icons that Spook cannot use.
 *
 * The files somebody adds are in icons/. The results of Iconify come from
 * Iconify itself, so these need the internet, and can change with it.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";
import sharp from "sharp";
import { localize, openEntity, spookPanel } from "./builders";
import { readBrokenState } from "./broken-home";
import { takeShots, type Shot } from "./shot";

const here = dirname(fileURLToPath(import.meta.url));
const files = join(here, "icons");

// The ghost himself, for a logo to trace.
const LOGO = join(here, "..", "..", "design", "spook", "spook.svg");

/** A view of the dashboard with icons on it, without what is around it. */
function iconView(name: string, view: string): Shot {
  return {
    name,
    path: `/icons-home/${view}`,
    async prepare(page) {
      // The bundle draws the icons once it has them.
      await page.locator("hui-grid-section").first().waitFor();
      await page.waitForTimeout(1_500);
    },
    target: (page) => [
      page.locator("hui-view-badges").first(),
      page.locator("hui-grid-section").first(),
    ],
    padding: 16,
    viewport: { width: 620, height: 800 },
  };
}

/** The icon field in the settings of an entity, searched. */
function iconPicker(name: string, entityId: string, search: string): Shot {
  return {
    name,
    path: "/config/entities",
    async prepare(page) {
      const dialog = await openEntity(page, entityId);
      await dialog
        .getByRole("button", {
          name: await localize(page, "ui.dialogs.more_info_control.settings"),
          exact: true,
        })
        .click();
      const picker = dialog.locator("ha-icon-picker").first();
      await picker.waitFor();
      await picker.click();
      await page.waitForTimeout(800);
      await page.keyboard.type(search);
      await page.waitForTimeout(1_500);
    },
    // The list of the picker is a dialog too, and comes after.
    target: (page) =>
      page.locator("ha-more-info-dialog").getByRole("dialog").first(),
    cutout: true,
    viewport: { width: 1000, height: 1000 },
  };
}

/** A part of the Icons page of the panel, in the state worth showing. */
function iconsPage(
  name: string,
  query: string,
  block: (panel: ReturnType<typeof spookPanel>) => Locator,
  ready?: (
    panel: ReturnType<typeof spookPanel>,
    page: Page,
  ) => Promise<unknown>,
  more: Partial<Shot> = {},
): Shot {
  return {
    name,
    path: `/spook/tools/icons${query}`,
    async prepare(page) {
      const panel = spookPanel(page);
      await panel.locator("[data-grid] [data-icon]").first().waitFor();
      await ready?.(panel, page);
      await block(panel).waitFor();
      await block(panel).scrollIntoViewIfNeeded();
      await page.waitForTimeout(1_000);
    },
    target: (page) => block(spookPanel(page)),
    padding: 0,
    viewport: { width: 1000, height: 2600 },
    ...more,
  };
}

/** Hand files to the upload card, the way dropping them there does. */
async function addFiles(
  panel: ReturnType<typeof spookPanel>,
  added: { name: string; mimeType: string; buffer: Buffer }[],
) {
  await panel.locator("[data-file-input]").setInputFiles(added);
  for (const { name } of added) {
    const card = panel.locator(`[data-upload="${name}"]`);
    await card.locator("[data-cleaned], [data-refused]").first().waitFor();
  }
}

const drawing = (name: string) => ({
  name,
  mimeType: "image/svg+xml",
  buffer: readFileSync(join(files, name)),
});

/** One of the drawings as the kind of picture a website has. */
async function picture(source: string, name: string) {
  const image = sharp(source, { density: 300 }).resize(512);
  const isPhoto = name.endsWith(".jpg");
  return {
    name,
    mimeType: isPhoto ? "image/jpeg" : "image/png",
    buffer: await (isPhoto ? image.jpeg() : image.png()).toBuffer(),
  };
}

const detail = (panel: ReturnType<typeof spookPanel>) =>
  panel.getByRole("dialog").last();

const DETAIL = { cutout: true, viewport: { width: 1280, height: 1000 } };

const icons: Shot[] = [
  iconView("icons-dashboard", "ghosts"),
  iconView("icons-local-dashboard", "harbour"),
  {
    ...iconView("icons-iconify-dashboard", "heaters"),
    target: (page) => page.locator("hui-grid-section").first(),
  },
  iconPicker("icons-picker", "light.hallway_light", "mood"),
  iconPicker("icons-local-picker", "switch.shed_light", "my:"),
  iconsPage(
    "icons-tab",
    "?q=house",
    (panel) =>
      panel
        .locator("section")
        .filter({ has: panel.locator("[data-search]") })
        .last(),
    undefined,
    // From the search field down to the sixth row of icons.
    {
      until: (page) =>
        spookPanel(page).locator("[data-grid] [data-icon]").nth(35),
      cutout: true,
    },
  ),
  iconsPage("icons-tab-mine", "?icon=my:sail-boat", detail, undefined, {
    ...DETAIL,
    viewport: { width: 1280, height: 1250 },
  }),
  iconsPage(
    "icons-tab-where-used",
    "?icon=my:sail-boat",
    (panel) => panel.locator("[data-usages]"),
    (panel) => panel.locator("[data-usage]").first().waitFor(),
    { ...DETAIL, cutout: false, padding: 16 },
  ),
  iconsPage(
    "icons-iconify-detail",
    "?icon=my:heater",
    detail,
    undefined,
    DETAIL,
  ),
  iconsPage(
    "icons-make-mine",
    "?icon=mdi:ghost",
    detail,
    async (panel) => {
      await panel.locator("[data-make-mine]").click();
      await panel.locator("[data-composed]").first().waitFor();
    },
    DETAIL,
  ),
  iconsPage("icons-clean-up", "?clean=thermometer.svg", (panel) =>
    panel.locator('[data-upload="thermometer.svg"]'),
  ),
  iconsPage(
    "icons-upload",
    "",
    (panel) => panel.locator("[data-uploads]"),
    (panel) =>
      addFiles(
        panel,
        [
          "Desk Lamp.svg",
          "Holiday Home.svg",
          "Tilted Window.svg",
          "Label.svg",
        ].map(drawing),
      ),
  ),
  iconsPage(
    "icons-upload-picture",
    "",
    (panel) => panel.locator("[data-uploads]"),
    async (panel) =>
      addFiles(panel, [
        await picture(LOGO, "logo.png"),
        await picture(join(files, "silhouette-cat.svg"), "silhouette-cat.png"),
        await picture(join(files, "photo-moon.svg"), "photo-moon.jpg"),
      ]),
  ),
  iconsPage(
    "icons-iconify",
    "",
    (panel) => panel.locator("[data-iconify]"),
    async (panel) => {
      await panel.locator("input[data-iconify-query]").fill("heater");
      await panel.locator("[data-iconify-search]").click();
      const result = panel.locator('[data-iconify-result="lucide:heater"]');
      await result.waitFor();
      await result.click();
      await panel.locator("[data-iconify-pick]").waitFor();
    },
  ),
  iconsPage(
    "icons-compose",
    "?compose=mdi:bell",
    (panel) => panel.locator("[data-compose]"),
    async (panel, page) => {
      await panel.locator("[data-add-step]").click();
      // A badge, and the clock in it: the fields hold the choices by place,
      // and their words are in the language of the run.
      await panel.getByRole("menuitem").nth(1).click();
      await panel.locator("[data-step-badge]").click();
      await panel.getByRole("option").nth(3).click();
      await page.waitForTimeout(500);
    },
  ),
];

takeShots(icons, () => readBrokenState().tokens);
