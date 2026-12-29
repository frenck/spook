/**
 * The screenshots on the website, one test per shot.
 *
 * Each runs once for every language and theme in playwright.config.ts. A
 * shot opens a page, gets it into the state worth showing, and optionally
 * names what to crop to. Adding one is adding an entry to `shots`.
 *
 * Nothing here looks for English words: labels come from the frontend's own
 * translations, Spook's text from Spook's, and the names of the home from
 * seed/names, all in the language of the run.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { action, actionWithResponse, relabelChoices } from "./actions";
import {
  flowDialog,
  helperForm,
  helperTranslations,
  highlight,
  localize,
  openEntity,
  repair,
  repairTitle,
  searchForTheGhost,
  spook,
  spookOptions,
  spookPanel,
  startHelper,
  type Name,
} from "./builders";
import { openAgain } from "./frontend";
import { OWNER, readState } from "./home-assistant";
import { names } from "./names";
import { takeShots, type Shot } from "./shot";

/**
 * The Add action dialog of the automation editor, searched for a word. The
 * word is per language, under `search` in seed/names: a language without
 * one skips the shot, rather than searching German actions for an English
 * word.
 */
function actionSearch(name: string, topic: string): Shot {
  return {
    name: `actions-search-${name}`,
    path: "/config/automation/edit/new",
    async prepare(page, language) {
      const query = names(language).search(topic);
      test.skip(!query, `No word to search for in ${language}`);

      const addAction = await localize(
        page,
        "ui.panel.config.automation.editor.actions.add",
      );
      await page
        .locator("manual-automation-editor")
        .getByRole("button", { name: addAction, exact: true })
        .click();
      const dialog = page.locator("add-automation-element-dialog");
      await dialog.locator("ha-input-search input").fill(query!);
      await dialog
        .locator("ha-automation-add-search ha-list-item-button")
        .nth(3)
        .waitFor();
    },
    target: (page) =>
      page.locator("add-automation-element-dialog").getByRole("dialog"),
    cutout: true,
  };
}

/** Spook's inverse helper, being set up, at its first step. */
function startInverse(page: Page, language: string) {
  return startHelper(page, language, "spook_inverse");
}

// How the hallway light was before the History shot switched it.
let hallwayLightWas: string | undefined;

/** Switches the hallway light, through the switch it runs on. */
async function switchHallwayLight(page: Page, service: "turn_on" | "turn_off") {
  await page.evaluate(
    (service) =>
      (document.querySelector("home-assistant") as any).hass.callService(
        "input_boolean",
        service,
        { entity_id: "input_boolean.hallway_light" },
      ),
    service,
  );
}

/**
 * The page of a device, without the activity column: what it is, and what
 * it has.
 */
function devicePage(page: Page): Locator[] {
  const device = page.locator("ha-config-device-page");
  // Not the header: it runs the whole width, over the activity column too.
  return [device.locator(".column").nth(0), device.locator(".column").nth(1)];
}

/**
 * The first visit to the Marketplace asks you to read a notice and agree.
 * Agree, the way a person does: the checkbox, then on to its button, which
 * comes right after "Go back". By keyboard, so it works in any language.
 */
async function agreeToTheMarketplace(page: Page) {
  const agree = page.getByRole("checkbox");
  if (!(await agree.count())) {
    return;
  }
  await agree.first().click({ force: true });
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await agree.first().waitFor({ state: "detached" });
}

// Spook in the Marketplace, by the ID of its repository on GitHub.
const MARKETPLACE_SPOOK = "/marketplace/repository/605635573";

// Spook's actions, filled in with the home in seed/: its areas, floors,
// labels, lamps and helpers. IDs as they are, they are the same in every
// language; what people read through `name`, from seed/names.
const actions: Shot[] = [
  // Areas.
  action("homeassistant.create_area", (name) => ({
    data: {
      name: name("examples.new_area"),
      icon: "mdi:ghost",
      aliases: [name("examples.new_area_alias")],
    },
  })),
  action("homeassistant.delete_area", { data: { area_id: "attic" } }),
  action("homeassistant.add_alias_to_area", (name) => ({
    data: { area_id: "living_room", alias: [name("examples.area_alias")] },
  })),
  action("homeassistant.remove_alias_from_area", (name) => ({
    data: { area_id: "living_room", alias: [name("examples.area_alias")] },
  })),
  action("homeassistant.set_area_aliases", (name) => ({
    data: {
      area_id: "living_room",
      aliases: [name("examples.area_alias"), name("examples.other_area_alias")],
    },
  })),
  action("homeassistant.add_device_to_area", {
    data: { area_id: "living_room", device_id: { deviceOf: "sun" } },
  }),
  action("homeassistant.remove_device_from_area", {
    data: { device_id: { deviceOf: "sun" } },
  }),
  action("homeassistant.add_entity_to_area", {
    data: { area_id: "kitchen", entity_id: "number.kitchen_fan_speed" },
  }),
  action("homeassistant.remove_entity_from_area", {
    data: { entity_id: "light.hallway_light" },
  }),

  // Floors.
  action("homeassistant.create_floor", (name) => ({
    data: {
      name: name("examples.new_floor"),
      icon: "mdi:home-floor-2",
      level: 2,
      aliases: [name("examples.new_floor_alias")],
    },
  })),
  action("homeassistant.delete_floor", { data: { floor_id: "basement" } }),
  action("homeassistant.add_alias_to_floor", (name) => ({
    data: { floor_id: "ground_floor", alias: [name("examples.floor_alias")] },
  })),
  action("homeassistant.remove_alias_from_floor", (name) => ({
    data: { floor_id: "ground_floor", alias: [name("examples.floor_alias")] },
  })),
  action("homeassistant.set_floor_aliases", (name) => ({
    data: {
      floor_id: "ground_floor",
      aliases: [
        name("examples.floor_alias"),
        name("examples.other_floor_alias"),
      ],
    },
  })),
  action("homeassistant.add_area_to_floor", {
    data: { floor_id: "first_floor", area_id: "attic" },
  }),
  action("homeassistant.remove_area_from_floor", {
    data: { area_id: "attic" },
  }),

  // Labels.
  action("homeassistant.create_label", (name) => ({
    data: {
      name: name("examples.new_label"),
      description: name("examples.new_label_description"),
      icon: "mdi:ghost",
      color: "purple",
    },
  })),
  action("homeassistant.delete_label", { data: { label_id: "christmas" } }),
  action("homeassistant.add_label_to_area", {
    data: { label_id: "christmas", area_id: "living_room" },
  }),
  action("homeassistant.remove_label_from_area", {
    data: { label_id: "christmas", area_id: "living_room" },
  }),
  action("homeassistant.add_label_to_device", {
    data: { label_id: "christmas", device_id: { deviceOf: "sun" } },
  }),
  action("homeassistant.remove_label_from_device", {
    data: { label_id: "christmas", device_id: { deviceOf: "sun" } },
  }),
  action("homeassistant.add_label_to_entity", {
    data: { label_id: "christmas", entity_id: "light.living_room_lamp" },
  }),
  action("homeassistant.remove_label_from_entity", {
    data: { label_id: "night_light", entity_id: "light.hallway_light" },
  }),

  // Devices and entities.
  action("homeassistant.disable_device", {
    data: { device_id: { deviceOf: "sun" } },
  }),
  action("homeassistant.enable_device", {
    data: { device_id: { deviceOf: "sun" } },
  }),
  action("homeassistant.disable_entity", {
    data: { entity_id: "light.bedroom_lamp" },
  }),
  action("homeassistant.enable_entity", {
    data: { entity_id: "light.bedroom_lamp" },
  }),
  action("homeassistant.hide_entity", {
    data: { entity_id: "input_boolean.bedroom_lamp" },
  }),
  action("homeassistant.unhide_entity", {
    data: { entity_id: "input_boolean.bedroom_lamp" },
  }),
  action("homeassistant.rename_entity", (name) => ({
    data: {
      entity_id: "light.hallway_light",
      name: name("examples.new_entity_name"),
    },
  })),
  action("homeassistant.update_entity_id", {
    data: { entity_id: "light.hallway_light", new_entity_id: "light.hall" },
  }),
  action("homeassistant.list_orphaned_database_entities"),
  action("homeassistant.delete_all_orphaned_entities"),

  // Integrations.
  action("homeassistant.disable_config_entry", {
    data: { config_entry_id: { entry: "radio_browser" } },
  }),
  action("homeassistant.enable_config_entry", {
    data: { config_entry_id: { entry: "radio_browser" } },
  }),
  action("homeassistant.disable_polling", {
    data: { config_entry_id: { entry: "radio_browser" } },
  }),
  action("homeassistant.enable_polling", {
    data: { config_entry_id: { entry: "radio_browser" } },
  }),
  action("homeassistant.ignore_all_discovered"),
  action("homeassistant.restart"),

  // Helpers and numbers.
  action("input_number.create", (name) => ({
    data: {
      name: name("examples.new_input_number"),
      min: 20,
      max: 32,
      step: 0.5,
      initial: 26,
      mode: "slider",
      unit_of_measurement: "°C",
      icon: "mdi:pool",
    },
  })),
  action("input_number.delete", {
    data: { entity_id: "input_number.bedroom_temperature" },
  }),
  action("input_number.increment", {
    target: { entity_id: "input_number.bedroom_temperature" },
    data: { amount: 0.5 },
  }),
  action("input_number.decrement", {
    target: { entity_id: "input_number.bedroom_temperature" },
    data: { amount: 0.5 },
  }),
  action("input_number.max", {
    target: { entity_id: "input_number.bedroom_temperature" },
  }),
  action("input_number.min", {
    target: { entity_id: "input_number.bedroom_temperature" },
  }),
  action("input_select.random", {
    target: { entity_id: "input_select.movie_night" },
  }),
  action("input_select.shuffle", {
    target: { entity_id: "input_select.movie_night" },
  }),
  action("input_select.sort", {
    target: { entity_id: "input_select.movie_night" },
  }),
  action("number.increment", {
    target: { entity_id: "number.kitchen_fan_speed" },
    data: { amount: 1 },
  }),
  action("number.decrement", {
    target: { entity_id: "number.kitchen_fan_speed" },
    data: { amount: 1 },
  }),
  action("number.max", { target: { entity_id: "number.kitchen_fan_speed" } }),
  action("number.min", { target: { entity_id: "number.kitchen_fan_speed" } }),

  // People and places.
  action("person.add_device_tracker", {
    data: {
      entity_id: "person.franck_nijhof",
      device_tracker: "device_tracker.new_phone",
    },
  }),
  action("person.remove_device_tracker", {
    data: {
      entity_id: "person.franck_nijhof",
      device_tracker: "device_tracker.old_phone",
    },
  }),
  action("zone.create", (name) => ({
    data: {
      name: name("examples.new_zone"),
      icon: "mdi:briefcase",
      latitude: 52.0907,
      longitude: 5.1214,
      radius: 100,
    },
  })),
  action("zone.update", {
    data: { entity_id: "zone.gym", radius: 200 },
  }),
  action("zone.delete", { data: { entity_id: "zone.gym" } }),

  // Repairs and the recorder.
  action("repairs.create", (name) => ({
    data: {
      title: name("examples.new_repair"),
      description: name("examples.new_repair_description"),
      issue_id: "hungry_ghost",
      severity: "warning",
      persistent: true,
    },
  })),
  action("repairs.remove", { data: { issue_id: "hungry_ghost" } }),

  // The odd ones out.
  action("blueprint.import", {
    data: {
      url: "https://github.com/home-assistant/core/blob/dev/homeassistant/components/automation/blueprints/motion_light.yaml",
    },
  }),
  action("select.random", { target: { entity_id: "select.ghost_mood" } }),
  action("spook.boo"),
  action("spook.random_fail"),
  // The hallway light goes on and off first, so History has something to
  // tell, and is left the way it was found.
  actionWithResponse(
    "spook.history",
    {
      target: { entity_id: "light.hallway_light" },
      data: { state: "on", window: { minutes: 3 } },
    },
    async (page) => {
      hallwayLightWas = await page.evaluate(
        () =>
          (document.querySelector("home-assistant") as any).hass.states[
            "input_boolean.hallway_light"
          ]?.state,
      );
      for (const [service, seconds] of [
        ["turn_on", 3],
        ["turn_off", 1],
        ["turn_on", 2],
        ["turn_off", 0],
      ] as const) {
        await switchHallwayLight(page, service);
        await page.waitForTimeout(seconds * 1_000);
      }
    },
    async (page) => {
      // A failure halfway can leave it either way, so both are put back.
      if (hallwayLightWas === "on" || hallwayLightWas === "off") {
        await switchHallwayLight(
          page,
          hallwayLightWas === "on" ? "turn_on" : "turn_off",
        );
      }
      hallwayLightWas = undefined;
    },
  ),
  // Two days of hourly readings for the living room first, so Value
  // history has the last day and the one before it to tell about.
  actionWithResponse(
    "spook.value_history",
    {
      target: { entity_id: "sensor.living_room_thermometer" },
      data: {
        window: { active_choice: "in_the_last", in_the_last: { hours: 24 } },
        compared_to: "day_before",
      },
    },
    async (page) => {
      await page.evaluate(() => {
        const lastHour = new Date();
        lastHour.setUTCMinutes(0, 0, 0);
        const stats = [];
        for (let hoursBack = 48; hoursBack >= 1; hoursBack--) {
          const start = new Date(lastHour.getTime() - hoursBack * 3_600_000);
          // Warmer in the afternoon, and a little warmer today.
          const warmth = Math.sin(((start.getHours() - 9) / 24) * 2 * Math.PI);
          const mean = 21 + 3 * warmth + (hoursBack <= 24 ? 1.5 : 0);
          stats.push({
            start: start.toISOString(),
            mean: Math.round(mean * 10) / 10,
            min: Math.round((mean - 0.4) * 10) / 10,
            max: Math.round((mean + 0.4) * 10) / 10,
          });
        }
        return (
          document.querySelector("home-assistant") as any
        ).hass.callService("recorder", "import_statistics", {
          statistic_id: "sensor.living_room_thermometer",
          source: "recorder",
          unit_of_measurement: "°C",
          has_mean: true,
          has_sum: false,
          stats,
        });
      });
      // The recorder writes them in its own time.
      await page.waitForTimeout(3_000);

      // The action page does not load the names of the choices of a list,
      // so Compared to would show its keys. A period would too, inside the
      // window, which is why this one looks back 24 hours instead.
      await page.evaluate(() =>
        (
          document.querySelector("home-assistant") as any
        ).hass.loadBackendTranslation("selector", "spook"),
      );
      await relabelChoices(page);
    },
  ),
  // The forecast of the seed has a shower now and one six hours on, so the
  // next 12 hours have a dry stretch whenever the run is.
  actionWithResponse(
    "spook.find_weather_window",
    {
      target: { entity_id: "weather.home" },
      data: {
        window: { active_choice: "in_the_next", in_the_next: { hours: 12 } },
        dry_for: { hours: 3 },
        // The seed never goes above 10 °C, so this holds at any hour.
        temperature: {
          type: "below",
          value: { number: 25, unit_of_measurement: "°C" },
        },
        wind: {
          type: "below",
          value: { number: 40, unit_of_measurement: "km/h" },
        },
      },
    },
    async (page) => {
      // The action page does not load the names of the choices of a list.
      await page.evaluate(() =>
        (
          document.querySelector("home-assistant") as any
        ).hass.loadBackendTranslation("selector", "spook"),
      );
      await relabelChoices(page);
    },
  ),
  action("repairs.ignore_all"),
  action("repairs.unignore_all"),
  action("recorder.import_statistics", (name) => ({
    data: {
      statistic_id: "sensor.energy_meter",
      name: name("sensor.energy_meter"),
      source: "recorder",
      unit_of_measurement: "kWh",
      has_mean: false,
      has_sum: true,
      stats: [
        { start: "2025-01-01T00:00:00+00:00", state: 1520.5, sum: 1520.5 },
      ],
    },
  })),
  // More of the same, for the topics above.
  action("homeassistant.update_area", {
    data: {
      area_id: "living_room",
      floor_id: "ground_floor",
      icon: "mdi:sofa",
      temperature_entity_id: "sensor.living_room_thermometer",
    },
  }),
  action("homeassistant.update_floor", (name) => ({
    data: {
      floor_id: "first_floor",
      aliases: [name("examples.new_floor_alias")],
      icon: "mdi:home-floor-1",
      level: 1,
    },
  })),
  action("homeassistant.update_label", (name) => ({
    data: {
      label_id: "night_light",
      name: name("examples.renamed_label"),
      color: "amber",
    },
  })),
  action("homeassistant.update_device", (name) => ({
    data: {
      device_id: { deviceOf: "sun" },
      name_by_user: name("examples.device_name"),
    },
  })),

  // Categories.
  action("homeassistant.create_category", (name) => ({
    data: {
      scope: "automation",
      name: name("examples.new_category"),
      icon: "mdi:shield-home",
    },
  })),
  action("homeassistant.update_category", (name) => ({
    data: {
      scope: "automation",
      category_id: "lighting",
      name: name("examples.renamed_category"),
    },
  })),
  action("homeassistant.delete_category", {
    data: { scope: "automation", category_id: "lighting" },
  }),
  action("homeassistant.add_category_to_entity", {
    data: { category_id: "lighting", entity_id: "automation.movie_night" },
  }),
  action("homeassistant.remove_category_from_entity", {
    data: {
      category_id: "lighting",
      entity_id: "automation.hallway_light_at_sunset",
    },
  }),

  // Entities, and the assistants that see them.
  action("homeassistant.expose_entity", {
    data: {
      entity_id: "light.living_room_lamp",
      assistants: ["conversation"],
    },
  }),
  action("homeassistant.unexpose_entity", {
    data: { entity_id: "light.bedroom_lamp", assistants: ["conversation"] },
  }),
  action("homeassistant.set_entity_icon", {
    data: { entity_id: "light.hallway_light", icon: "mdi:ceiling-light" },
  }),
  action("homeassistant.add_alias_to_entity", (name) => ({
    data: {
      entity_id: "light.living_room_lamp",
      alias: [name("examples.entity_alias")],
    },
  })),
  action("homeassistant.remove_alias_from_entity", (name) => ({
    data: {
      entity_id: "light.living_room_lamp",
      alias: [name("examples.entity_alias")],
    },
  })),
  action("homeassistant.set_entity_aliases", (name) => ({
    data: {
      entity_id: "light.living_room_lamp",
      aliases: [
        name("examples.entity_alias"),
        name("examples.other_entity_alias"),
      ],
    },
  })),

  // Users.
  action("homeassistant.disable_user", (name) => ({
    data: { user_id: { user: name("user.babysitter") } },
  })),
  action("homeassistant.enable_user", (name) => ({
    data: { user_id: { user: name("user.babysitter") } },
  })),

  // Making and removing helpers.
  action("input_boolean.create", (name) => ({
    data: {
      name: name("examples.new_input_boolean"),
      icon: "mdi:palm-tree",
      initial: false,
    },
  })),
  action("input_boolean.delete", {
    data: { entity_id: "input_boolean.guest_mode" },
  }),
  action("input_button.create", (name) => ({
    data: { name: name("examples.new_input_button"), icon: "mdi:cookie" },
  })),
  action("input_button.delete", {
    data: { entity_id: "input_button.doorbell" },
  }),
  action("input_datetime.create", (name) => ({
    data: {
      name: name("examples.new_input_datetime"),
      has_date: false,
      has_time: true,
      initial: "07:00:00",
      icon: "mdi:alarm",
    },
  })),
  action("input_datetime.delete", {
    data: { entity_id: "input_datetime.alarm_clock" },
  }),
  action("input_number.set_range", {
    target: { entity_id: "input_number.bedroom_temperature" },
    data: { min: 16, max: 24, step: 0.5 },
  }),
  action("input_select.create", (name) => ({
    data: {
      name: name("examples.house_mode.name"),
      options: [
        name("examples.house_mode.options.home"),
        name("examples.house_mode.options.away"),
        name("examples.house_mode.options.night"),
      ],
      icon: "mdi:home-switch",
    },
  })),
  action("input_select.delete", {
    data: { entity_id: "input_select.movie_night" },
  }),
  action("input_select.reverse", {
    target: { entity_id: "input_select.movie_night" },
  }),
  action("input_text.create", (name) => ({
    data: {
      name: name("examples.new_input_text"),
      max: 100,
      mode: "text",
      icon: "mdi:note-text",
    },
  })),
  action("input_text.delete", {
    data: { entity_id: "input_text.welcome_message" },
  }),
  action("counter.increment", {
    target: { entity_id: "counter.coffee_cups" },
    data: { amount: 2 },
  }),
  action("counter.decrement", {
    target: { entity_id: "counter.coffee_cups" },
    data: { amount: 2 },
  }),
  action("counter.create", (name) => ({
    data: {
      name: name("examples.new_counter"),
      initial: 0,
      minimum: 0,
      step: 1,
      restore: true,
      icon: "mdi:cookie",
    },
  })),
  action("counter.delete", { data: { entity_id: "counter.coffee_cups" } }),
  action("timer.create", (name) => ({
    data: {
      name: name("examples.new_timer"),
      duration: { hours: 0, minutes: 12, seconds: 0 },
      restore: true,
      icon: "mdi:pizza",
    },
  })),
  action("timer.delete", { data: { entity_id: "timer.laundry" } }),
  action("timer.set_duration", {
    target: { entity_id: "timer.laundry" },
    data: { duration: "01:30:00" },
  }),
  action("schedule.create", (name) => ({
    data: {
      name: name("examples.new_schedule"),
      icon: "mdi:sprinkler",
      monday: [{ from: "06:00:00", to: "06:30:00" }],
      thursday: [{ from: "06:00:00", to: "06:30:00" }],
    },
  })),
  action("schedule.delete", { data: { entity_id: "schedule.heating" } }),
  action("schedule.set_day", {
    target: { entity_id: "schedule.heating" },
    data: { day: "saturday", blocks: [{ from: "09:00:00", to: "23:00:00" }] },
  }),

  // Lights.
  action("light.set_brightness", {
    target: { entity_id: "light.living_room_lamp" },
    data: { brightness_pct: 40, transition: 2 },
  }),
  action("light.increase_brightness", {
    target: { entity_id: "light.kitchen_lights" },
    data: { step_pct: 10 },
  }),
  action("light.decrease_brightness", {
    target: { entity_id: "light.bedroom_lamp" },
    data: { step_pct: 10 },
  }),
  action("light.set_color", {
    target: { entity_id: "light.living_room_lamp" },
    data: { rgb_color: [255, 136, 0] },
  }),
  action("light.set_color_temperature", {
    target: { entity_id: "light.bedroom_lamp" },
    data: { kelvin: 2700 },
  }),
  action("light.increase_color_temperature", {
    target: { entity_id: "light.kitchen_lights" },
    data: { step_kelvin: 500 },
  }),
  action("light.decrease_color_temperature", {
    target: { entity_id: "light.bedroom_lamp" },
    data: { step_kelvin: 500 },
  }),
  action("light.set_effect", {
    target: { entity_id: "light.living_room_lamp" },
    data: { effect: "Colorloop" },
  }),

  // Up and down, a step at a time.
  action("climate.increase_temperature", {
    target: { entity_id: "climate.bedroom_thermostat" },
    data: { step: 0.5 },
  }),
  action("climate.decrease_temperature", {
    target: { entity_id: "climate.bedroom_thermostat" },
    data: { step: 0.5 },
  }),
  action("climate.increase_humidity", {
    target: { entity_id: "climate.bedroom_thermostat" },
    data: { step: 5 },
  }),
  action("climate.decrease_humidity", {
    target: { entity_id: "climate.bedroom_thermostat" },
    data: { step: 5 },
  }),
  action("water_heater.increase_temperature", {
    target: { entity_id: "water_heater.boiler" },
    data: { step: 5 },
  }),
  action("water_heater.decrease_temperature", {
    target: { entity_id: "water_heater.boiler" },
    data: { step: 5 },
  }),
  action("cover.increase_position", {
    target: { entity_id: "cover.living_room_blinds" },
    data: { step: 10 },
  }),
  action("cover.decrease_position", {
    target: { entity_id: "cover.living_room_blinds" },
    data: { step: 10 },
  }),
  action("cover.increase_tilt_position", {
    target: { entity_id: "cover.living_room_blinds" },
    data: { step: 10 },
  }),
  action("cover.decrease_tilt_position", {
    target: { entity_id: "cover.living_room_blinds" },
    data: { step: 10 },
  }),
  action("valve.increase_position", {
    target: { entity_id: "valve.garden_tap" },
    data: { step: 25 },
  }),
  action("valve.decrease_position", {
    target: { entity_id: "valve.garden_tap" },
    data: { step: 25 },
  }),
  action("humidifier.increase_humidity", {
    target: { entity_id: "humidifier.basement_dehumidifier" },
    data: { step: 5 },
  }),
  action("humidifier.decrease_humidity", {
    target: { entity_id: "humidifier.basement_dehumidifier" },
    data: { step: 5 },
  }),
  action("media_player.increase_volume", {
    target: { entity_id: "media_player.kitchen_speaker" },
    data: { step: 5 },
  }),
  action("media_player.decrease_volume", {
    target: { entity_id: "media_player.kitchen_speaker" },
    data: { step: 5 },
  }),

  // Groups.
  action("group.add_members", {
    data: {
      group: "group.downstairs_lights",
      members: ["light.hallway_light"],
    },
  }),
  action("group.remove_members", {
    data: {
      group: "group.downstairs_lights",
      members: ["light.kitchen_lights"],
    },
  }),
  action("group.set_members", {
    data: {
      group: "group.downstairs_lights",
      members: [
        "light.living_room_lamp",
        "light.kitchen_lights",
        "light.hallway_light",
      ],
    },
  }),

  // Calendars and lists.
  action("calendar.delete_event", (name) => ({
    target: { entity_id: "calendar.family" },
    data: {
      summary: name("examples.calendar_event"),
      start_date_time: "2026-12-03 15:00:00",
    },
  })),
  action(
    "calendar.update_event",
    (name) => ({
      target: { entity_id: "calendar.family" },
      data: {
        summary: name("examples.calendar_event"),
        shift: { hours: 1, minutes: 0, seconds: 0 },
      },
    }),
    // The longest form of them all: the shift is at the very bottom.
    { width: 1000, height: 2600 },
  ),
  action("todo.move_item", (name) => ({
    target: { entity_id: "todo.shopping_list" },
    data: { item: name("examples.todo_item"), position: "top" },
  })),

  // And the rest.
  action("automation.turn_on_for", {
    target: { entity_id: "automation.movie_night" },
    data: { duration: { hours: 2, minutes: 0, seconds: 0 } },
  }),
  action("sensor.set_display_precision", {
    data: { entity_id: "sensor.living_room_thermometer", display_precision: 1 },
  }),
  action("repairs.list", {
    data: { include_ignored: true, domain: "spook" },
  }),
  action("spook.wait_for_condition", {
    data: {
      condition: {
        condition: "state",
        entity_id: "binary_sensor.front_door",
        state: "off",
      },
      timeout: { hours: 0, minutes: 5, seconds: 0 },
    },
  }),

  // Turning something on or off for a while, or stepping through what it can
  // do, per kind of device.
  ...(
    [
      ["homeassistant", "light.living_room_lamp"],
      ["light", "light.hallway_light"],
      ["switch", "switch.coffee_machine"],
      ["fan", "fan.bedroom_fan"],
      ["climate", "climate.bedroom_thermostat"],
      ["humidifier", "humidifier.basement_dehumidifier"],
      ["input_boolean", "input_boolean.guest_mode"],
      ["media_player", "media_player.kitchen_speaker"],
      ["remote", "remote.living_room_remote"],
      ["siren", "siren.hallway_siren"],
    ] as const
  ).flatMap(([domain, entity_id]) => [
    action(`${domain}.turn_on_for`, {
      target: { entity_id },
      data: { duration: { hours: 0, minutes: 15, seconds: 0 } },
    }),
    action(`${domain}.turn_off_for`, {
      target: { entity_id },
      data: { duration: { hours: 0, minutes: 30, seconds: 0 } },
    }),
  ]),
  ...(
    [
      [
        "climate.next_preset_mode",
        "climate.bedroom_thermostat",
        ["eco", "comfort", "boost"],
      ],
      ["climate.next_hvac_mode", "climate.bedroom_thermostat", ["heat", "off"]],
      [
        "climate.next_fan_mode",
        "climate.bedroom_thermostat",
        ["low", "medium", "high"],
      ],
      ["climate.next_swing_mode", "climate.bedroom_thermostat", ["off", "on"]],
      [
        "climate.next_swing_horizontal_mode",
        "climate.bedroom_thermostat",
        ["off", "on"],
      ],
      [
        "fan.next_preset_mode",
        "fan.bedroom_fan",
        ["sleep", "natural", "turbo"],
      ],
      [
        "humidifier.next_mode",
        "humidifier.basement_dehumidifier",
        ["normal", "away"],
      ],
      [
        "light.next_effect",
        "light.living_room_lamp",
        ["Colorloop", "Rainbow", "Fireworks"],
      ],
      [
        "media_player.next_source",
        "media_player.kitchen_speaker",
        ["Spotify", "Radio", "Bluetooth"],
      ],
      [
        "media_player.next_sound_mode",
        "media_player.kitchen_speaker",
        ["Standard", "Movie", "Music"],
      ],
      [
        "remote.next_activity",
        "remote.living_room_remote",
        ["Netflix", "YouTube", "Spotify"],
      ],
      [
        "vacuum.next_fan_speed",
        "vacuum.robot_vacuum",
        ["quiet", "balanced", "turbo"],
      ],
      [
        "water_heater.next_operation_mode",
        "water_heater.boiler",
        ["eco", "performance"],
      ],
    ] as const
  ).map(([service, entity_id, options]) =>
    action(service, { target: { entity_id }, data: { cycle: true, options } }),
  ),

  // Home Assistant itself: integrations, entities and users.
  action("homeassistant.list_config_entries", {
    data: { state: "setup_retry" },
  }),
  action("homeassistant.update_config_entry", (name) => ({
    data: {
      config_entry_id: { entry: "local_calendar" },
      title: name("calendar.family"),
      disable_new_entities: true,
    },
  })),
  action("homeassistant.set_entity_device_class", {
    data: { entity_id: "binary_sensor.front_door", device_class: "window" },
  }),
  action("homeassistant.search_entities", {
    data: { area_id: "hallway", domain: "light" },
  }),
  action("homeassistant.get_entity_registry_entry", {
    data: { entity_id: "light.hallway_light" },
  }),
  action("homeassistant.list_users", {
    data: { include_system_generated: false },
  }),
  action("homeassistant.list_sessions", (name) => ({
    data: { user_id: { user: name("user.babysitter") } },
  })),
  action("homeassistant.sign_out_session", {
    data: { session_id: "9c4b0c2e3a1d4f5e8b7a6c5d4e3f2a1b" },
  }),
  action("homeassistant.sign_out_user", (name) => ({
    data: {
      user_id: { user: name("user.babysitter") },
      include_long_lived_tokens: true,
    },
  })),
  action("homeassistant.update_user", (name) => ({
    data: {
      user_id: { user: name("user.babysitter") },
      name: name("user.babysitter"),
      local_only: true,
    },
  })),
  action("homeassistant.set_user_language", (name) => ({
    data: { user_id: { user: name("user.babysitter") }, language: "fr" },
  })),
  action("homeassistant.set_time_zone", {
    data: { time_zone: "Europe/Amsterdam" },
  }),
  action("homeassistant.list_devices_and_entities"),

  // Voice, automations and scripts.
  action("assist_pipeline.set_preferred", {
    data: { pipeline: { assistant: "preferred" } },
  }),
  action("automation.run", {
    target: { entity_id: "automation.movie_night" },
    data: { skip_condition: true },
  }),
  action("automation.get_traces", {
    target: { entity_id: "automation.movie_night" },
    data: { limit: 3, only_failed: true },
  }),
  action("script.run_in", {
    target: { entity_id: "script.goodnight" },
    data: {
      duration: { hours: 0, minutes: 30, seconds: 0 },
      skip_if_missed: true,
    },
  }),
  action("script.run_at", {
    target: { entity_id: "script.goodnight" },
    data: { at: "2026-12-24 23:30:00", skip_if_missed: true },
  }),
  action("script.cancel_scheduled_run", {
    target: { entity_id: "script.goodnight" },
  }),
  action("script.list_scheduled_runs"),
  action("script.get_traces", {
    target: { entity_id: "script.goodnight" },
    data: { limit: 3, only_failed: true },
  }),
  action("scene.snapshot", {
    target: { area_id: "living_room" },
    data: { snapshot_id: "living_room" },
  }),
  action("scene.restore", {
    data: { snapshot_id: "living_room", transition: 3 },
  }),
  action("scene.forget", { data: { snapshot_id: "living_room" } }),

  // Calendars and lists.
  action("calendar.find_events", (name) => ({
    target: { entity_id: "calendar.family" },
    data: {
      search: name("examples.calendar_event"),
      duration: { days: 7, hours: 0, minutes: 0, seconds: 0 },
    },
  })),
  action("todo.add_items", (name) => ({
    target: { entity_id: "todo.shopping_list" },
    data: {
      items: [name("examples.todo_item"), name("examples.other_todo_item")],
      skip_existing: true,
    },
  })),
  action("todo.set_items_status", (name) => ({
    target: { entity_id: "todo.packing_list" },
    data: {
      items: [
        name("examples.packing_item"),
        name("examples.other_packing_item"),
      ],
      status: "needs_action",
    },
  })),
  action("todo.copy_items", {
    target: { entity_id: "todo.packing_list" },
    data: { to: "todo.shopping_list", status: "needs_action" },
  }),
  action("todo.move_items", {
    target: { entity_id: "todo.shopping_list" },
    data: { to: "todo.packing_list", status: "needs_action" },
  }),
  action("todo.shift_due", (name) => ({
    target: { entity_id: "todo.packing_list" },
    data: {
      duration: { days: 7, hours: 0, minutes: 0, seconds: 0 },
      items: name("examples.packing_item"),
    },
  })),

  // Heating, lights and media.
  action("climate.set_hvac_mode_for", {
    target: { entity_id: "climate.bedroom_thermostat" },
    data: {
      hvac_mode: "heat",
      duration: { hours: 8, minutes: 0, seconds: 0 },
    },
  }),
  action("light.fade", {
    target: { entity_id: "light.bedroom_lamp" },
    data: {
      duration: { hours: 0, minutes: 30, seconds: 0 },
      brightness_pct: 100,
      color_temp_kelvin: 4000,
    },
  }),
  action("light.stop_fade", { target: { entity_id: "light.bedroom_lamp" } }),
  action("media_player.fade_volume", {
    target: { entity_id: "media_player.kitchen_speaker" },
    data: {
      volume_level: 0.3,
      duration: { hours: 0, minutes: 15, seconds: 0 },
    },
  }),
  action("media_player.stop_fade_volume", {
    target: { entity_id: "media_player.kitchen_speaker" },
  }),
  action("media_player.announce", {
    target: { entity_id: "media_player.kitchen_speaker" },
    data: {
      media: {
        media_content_id: "media-source://media_source/local/doorbell.mp3",
        media_content_type: "audio/mpeg",
        metadata: { title: "doorbell.mp3" },
      },
      volume: 0.6,
      timeout: 30,
    },
  }),
  action("media_player.seek_forward", {
    target: { entity_id: "media_player.kitchen_speaker" },
    data: { seconds: 30 },
  }),

  // Dashboards and the sidebar.
  action("lovelace.get_config", { data: { url_path: "dashboard-guest" } }),
  action("lovelace.save_config", (name) => ({
    data: {
      url_path: "dashboard-guest",
      config: {
        views: [
          {
            title: name("examples.guest_dashboard"),
            cards: [{ type: "tile", entity: "light.living_room_lamp" }],
          },
        ],
      },
    },
  })),
  action("lovelace.create_dashboard", (name) => ({
    data: {
      url_path: "dashboard-guest",
      title: name("examples.guest_dashboard"),
      icon: "mdi:account-star",
      show_in_sidebar: true,
    },
  })),
  action("lovelace.delete_dashboard", {
    data: { url_path: "dashboard-guest" },
  }),
  action("lovelace.add_resource", {
    data: { url: "/local/my-card.js", resource_type: "module" },
  }),
  action("lovelace.remove_resource", { data: { url: "/local/my-card.js" } }),
  action("frontend.update_panel", (name) => ({
    data: {
      url_path: "dashboard-guest",
      title: name("examples.guest_dashboard"),
      icon: "mdi:account-star",
      show_in_sidebar: true,
    },
  })),

  // Helpers with other settings.
  action("counter.update", {
    target: { entity_id: "counter.coffee_cups" },
    data: { maximum: 10, step: 1, icon: "mdi:coffee" },
  }),
  action("input_boolean.update", {
    target: { entity_id: "input_boolean.guest_mode" },
    data: { icon: "mdi:account-star" },
  }),
  action("input_button.update", {
    target: { entity_id: "input_button.doorbell" },
    data: { icon: "mdi:bell-ring" },
  }),
  action("input_datetime.update", {
    target: { entity_id: "input_datetime.alarm_clock" },
    data: { has_date: false, has_time: true, icon: "mdi:alarm" },
  }),
  action("input_number.update", {
    target: { entity_id: "input_number.bedroom_temperature" },
    data: { min: 15, max: 23, mode: "slider" },
  }),
  action("input_select.update", {
    target: { entity_id: "input_select.movie_night" },
    data: {
      options: ["Ghostbusters", "Casper", "Coraline"],
      icon: "mdi:movie-open",
    },
  }),
  action("input_select.add_options", {
    target: { entity_id: "input_select.movie_night" },
    data: { options: ["Coraline"] },
  }),
  action("input_select.remove_options", {
    target: { entity_id: "input_select.movie_night" },
    data: { options: ["Casper"] },
  }),
  action("input_text.update", {
    target: { entity_id: "input_text.welcome_message" },
    data: { max: 255, icon: "mdi:message" },
  }),
  action("timer.update", {
    target: { entity_id: "timer.laundry" },
    data: { duration: { hours: 1, minutes: 30, seconds: 0 }, restore: true },
  }),
  action("timer.set_remaining", {
    target: { entity_id: "timer.laundry" },
    data: { remaining: { hours: 0, minutes: 5, seconds: 0 } },
  }),
  action("trend.set_sampling", {
    data: {
      entity_id: "binary_sensor.living_room_warming_up",
      min_gradient: 0.0005,
      sample_duration: 1800,
    },
  }),
  action("threshold.set_limits", {
    data: {
      entity_id: "binary_sensor.basement_humid",
      upper: 70,
      hysteresis: 2,
    },
  }),
  action("tod.set_times", {
    data: {
      entity_id: "binary_sensor.quiet_hours",
      after: "22:00:00",
      before: "07:00:00",
    },
  }),
  action("generic_thermostat.set_preset_temperature", {
    data: {
      entity_id: "climate.living_room_thermostat",
      preset: "away",
      temperature: 16,
    },
  }),
  action("generic_hygrostat.set_tolerances", {
    data: {
      entity_id: "humidifier.basement_dehumidifier",
      dry_tolerance: 3,
      wet_tolerance: 3,
    },
  }),
  action("statistics.set_sampling", {
    data: {
      entity_id: "sensor.basement_humidity_average",
      sampling_size: 20,
      max_age: { hours: 1, minutes: 0, seconds: 0 },
    },
  }),
  action("derivative.set_time_window", {
    data: {
      entity_id: "sensor.power_use",
      time_window: { hours: 0, minutes: 5, seconds: 0 },
    },
  }),
  action("history_stats.set_period", {
    data: {
      entity_id: "sensor.hallway_light_today",
      start: "{{ today_at() }}",
      end: "{{ now() }}",
    },
  }),
  action("filter.set_options", {
    data: {
      entity_id: "sensor.living_room_temperature_smoothed",
      time_constant: 10,
      precision: 1,
    },
  }),

  // Units and codes.
  action("number.set_unit_of_measurement", {
    data: {
      entity_id: "number.kitchen_fan_speed",
      unit_of_measurement: "%",
    },
  }),
  action("sensor.set_unit_of_measurement", {
    data: {
      entity_id: "sensor.washing_machine_power",
      unit_of_measurement: "kW",
    },
  }),
  action("weather.set_units", {
    data: {
      entity_id: { entityOf: "weather" },
      temperature_unit: "°F",
      wind_speed_unit: "mph",
    },
  }),
  action("lock.set_default_code", {
    data: { entity_id: "lock.front_door", default_code: "1234" },
  }),
  action("alarm_control_panel.set_default_code", {
    data: { entity_id: "alarm_control_panel.home_alarm", default_code: "1234" },
  }),

  // Energy, people and tags.
  action("energy.add_device", (name) => ({
    data: {
      stat_consumption: "sensor.washing_machine_energy",
      name: name("sensor.washing_machine_energy"),
      stat_rate: "sensor.washing_machine_power",
    },
  })),
  action("energy.remove_device", {
    data: { stat_consumption: "sensor.washing_machine_energy" },
  }),
  action("person.create", (name) => ({
    data: {
      name: name("examples.new_person"),
      device_trackers: "device_tracker.new_phone",
    },
  })),
  action("person.delete", { data: { entity_id: "person.franck_nijhof" } }),
  action("person.update", {
    target: { entity_id: "person.franck_nijhof" },
    data: { device_trackers: "device_tracker.new_phone" },
  }),
  action("tag.create", (name) => ({
    data: { name: name("examples.new_tag"), tag_id: "tea-tin" },
  })),
  action("tag.delete", { data: { entity_id: "tag.laundry_basket" } }),
  action("tag.update", (name) => ({
    target: { entity_id: "tag.laundry_basket" },
    data: { name: name("tag.laundry_basket") },
  })),
  action("mobile_app.ask", (name) => ({
    data: {
      device_id: { deviceOf: "mobile_app" },
      title: name("examples.question_title"),
      message: name("examples.question"),
      answers: [name("examples.answer_yes"), name("examples.answer_no")],
      timeout: { hours: 0, minutes: 10, seconds: 0 },
    },
  })),

  // Running Home Assistant: backups, updates, files and logs.
  action("backup.list"),
  action("backup.delete", { data: { backup_id: "a1b2c3d4" } }),
  action("backup.purge", { data: { keep: 5, dry_run: true } }),
  action("backup.create_manual", (name) => ({
    data: { name: name("examples.backup"), include_database: true },
  })),
  action("update.install_all", {
    target: { entity_id: "update.door_light" },
    data: { backup: true },
  }),
  action("update.get_release_notes", {
    target: { entity_id: "update.door_light" },
  }),
  action("media_source.list_media", {
    data: {
      media_content_id: "media-source://media_source/local/snapshots",
      recursive: true,
    },
  }),
  action("media_source.delete_media", {
    data: {
      media_content_id:
        "media-source://media_source/local/snapshots/front_door.jpg",
    },
  }),
  action("file.list", {
    data: { path: "/share/nvr-exports", pattern: "*.mp4", recursive: true },
  }),
  action("file.delete", {
    data: { path: "/share/nvr-exports/front_door.mp4" },
  }),
  action("http.list_bans"),
  action("http.unban_ip", { data: { ip_address: "203.0.113.7" } }),
  action("persistent_notification.list"),
  action("repairs.snooze", {
    data: {
      domain: "spook",
      issue_id: "hungry_ghost",
      duration: { days: 14, hours: 0, minutes: 0, seconds: 0 },
    },
  }),
  action("logger.set_integration_level", {
    data: { integration: "hue", level: "debug" },
  }),
  action("system_log.list", { data: { level: "error", limit: 10 } }),
  action("labs.enable_preview_feature", {
    data: { preview_feature: "frontend.winter_mode", create_backup: true },
  }),
  action("labs.disable_preview_feature", {
    data: { preview_feature: "frontend.winter_mode" },
  }),
  action("vacuum.get_segments", {
    target: { entity_id: "vacuum.robot_vacuum" },
  }),
  action("logbook.get_events", {
    data: {
      entity_id: "lock.front_door",
      duration: { hours: 24, minutes: 0, seconds: 0 },
    },
  }),
];

// What Spook adds per topic, as the Add action dialog finds it. The words
// to search for are under `search` in seed/names.
const searches: Shot[] = [
  actionSearch("area", "area"),
  actionSearch("floor", "floor"),
  actionSearch("label", "label"),
  actionSearch("input-number", "input_number"),
  actionSearch("number", "number"),
  actionSearch("input-select", "input_select"),
  actionSearch("person", "person"),
  actionSearch("zone", "zone"),
  actionSearch("repairs", "repairs"),
];

// What Spook finds in the seed home, one repair at a time.
const repairs: Shot[] = [
  repair(
    "unknown-entities",
    "automation_unknown_entity_references",
    "automation.movie_night.name",
  ),
  // One Spook can fix itself, with the choices it offers.
  repair("fix-empty-area", "empty_areas"),
  repair("empty-floor", "empty_floors"),
  repair("unused-label", "unused_labels"),
  repair(
    "area-unknown-sensors",
    "unknown_area_sensors_temperature",
    "area.living_room",
  ),
  repair("orphaned-statistics", "orphaned_statistics"),
  repair(
    "duplicate-resources",
    "lovelace_duplicate_resources",
    () => "/local/ghost-card.js",
  ),
  repair(
    "person-unknown-device-trackers",
    "person_unknown_device_trackers",
    () => OWNER.name,
  ),
  repair("energy-unknown-references", "energy_unknown_references"),
  repair("unknown-icons", "unknown_icons"),
  repair(
    "unknown-integration-entities",
    "unknown_integration_entities",
    () => "garage_sensors",
  ),
  repair(
    "unused-blueprints",
    "unused_blueprints",
    "blueprints.doorbell_flash.name",
  ),
  repair(
    "automation-unknown-areas",
    "automation_unknown_area_references",
    "automation.garage_lights_off_at_night.name",
  ),
  repair(
    "automation-unknown-devices",
    "automation_unknown_device_references",
    "automation.doorbell_flash.name",
  ),
  repair(
    "script-unknown-entities",
    "script_unknown_entity_references",
    "script.goodnight",
  ),
  repair(
    "script-unknown-areas",
    "script_unknown_area_references",
    "script.goodnight",
  ),
  repair(
    "script-unknown-devices",
    "script_unknown_device_references",
    "script.goodnight",
  ),
  repair(
    "scene-unknown-entities",
    "scene_unknown_entity_references",
    "scene.cozy_evening",
  ),
  repair(
    "dashboard-unknown-entities",
    "lovelace_unknown_entity_references",
    "dashboard.overview",
  ),
  repair(
    "group-unknown-members",
    "group_unknown_members",
    "group.downstairs_lights",
  ),
];

/**
 * One of Spook's triggers or conditions in the automation of the seed that
 * uses it, selected, so the sidebar of the editor shows what it is set to.
 * The position is which trigger or condition of the automation it is.
 */
function automationPart(
  kind: "trigger" | "condition",
  key: string,
  automation: string,
  position = 0,
  // A taller window, for options that would run off the bottom.
  viewport?: { width: number; height: number },
  // Where its name is, from the left. A short name, like Was, has what it
  // targets already there, and that opens the entity instead.
  nameAt = 90,
): Shot {
  const row = (page: Page) =>
    page
      .locator("manual-automation-editor")
      .locator(`ha-automation-${kind}-row`)
      .nth(position);

  return {
    name: `${kind}-${key.replace(/_/g, "-")}`,
    path: `/config/automation/edit/${automation}`,
    async prepare(page) {
      // On the name in the header of the row, left of what it targets.
      await row(page).click({ position: { x: nameAt, y: 24 } });
      await page.locator("ha-automation-sidebar").waitFor();

      // Opening some of them tidies their config in the editor, which
      // then offers to save, though nobody changed a thing.
      await page
        .locator("manual-automation-editor .fab-positioner")
        .evaluate((element) => (element.style.visibility = "hidden"));
      await relabelChoices(page, "ha-automation-sidebar");
      await page.waitForTimeout(500);
    },
    // The automation, and what is selected opened next to it.
    target: (page) => [
      page.locator("manual-automation-editor"),
      page.locator("ha-automation-sidebar"),
    ],
    padding: 0,
    viewport,
  };
}

// A window tall enough for the history conditions, which have more options
// than fit the usual one.
const TALL = { width: 1280, height: 1100 };

// Taller still, for Value history: its threshold comes last.
const TALLER = { width: 1280, height: 1500 };

// Each of Spook's triggers and conditions, in the automation of the seed
// made for it, by its ID in seed/automations.yaml.
const triggers: Shot[] = [
  automationPart("trigger", "automation_turned_off", "1732000000010"),
  automationPart("trigger", "device_discovered", "1732000000011"),
  automationPart("trigger", "recovered", "1732000000012"),
  automationPart("trigger", "device_added", "1732000000013"),
  automationPart("trigger", "stale", "1732000000014"),
  automationPart("trigger", "integration_added", "1732000000015"),
  automationPart("trigger", "integration_failed", "1732000000016"),
  automationPart("trigger", "position_reached", "1732000000017"),
  automationPart("trigger", "repair_issue_created", "1732000000018"),
  automationPart("trigger", "repair_issue_removed", "1732000000018", 1),
  automationPart("trigger", "target_temperature_reached", "1732000000019"),
  automationPart("trigger", "update_installed", "1732000000021"),
  automationPart("trigger", "script_started", "1732000000022"),
  automationPart("trigger", "state_changed", "1732000000023"),
  automationPart("trigger", "user_added", "1732000000024"),
  automationPart("trigger", "signed_in", "1732000000038"),
  automationPart("trigger", "all_of", "1732000000025"),
  automationPart("trigger", "debounce", "1732000000026"),
  automationPart("trigger", "sequence", "1732000000027"),
  automationPart("trigger", "while", "1732000000028"),
  automationPart("trigger", "watchdog", "1732000000029"),
  automationPart("trigger", "flapping", "1732000000030"),
  automationPart("trigger", "condition_met", "1732000000031"),
  automationPart("trigger", "temperature_expected", "1732000000046", 0, TALL),
];

const conditions: Shot[] = [
  automationPart("condition", "triggered_by_user", "1732000000010"),
  automationPart("condition", "not_triggered_by_user", "1732000000032"),
  automationPart("condition", "cooldown", "1732000000003"),
  automationPart("condition", "chance", "1732000000033"),
  automationPart("condition", "triggered_by_automation", "1732000000034"),
  automationPart("condition", "repair_issue_present", "1732000000035"),
  automationPart("condition", "is_at_target_temperature", "1732000000020"),
  automationPart("condition", "quota", "1732000000036"),
  automationPart("condition", "is_available", "1732000000037"),
  automationPart("condition", "is_signed_in", "1732000000039"),
  automationPart("condition", "was", "1732000000041", 0, TALL, 60),
  automationPart("condition", "time_spent", "1732000000042", 1, TALL),
  automationPart("condition", "how_often", "1732000000043", 0, TALL),
  automationPart("condition", "last_time", "1732000000044", 0, TALL),
  automationPart("condition", "value_history", "1732000000045", 0, TALLER),
  automationPart("condition", "rain_expected", "1732000000047", 0, TALL),
];

// Spook's helpers that set up in one step, filled in.
const helpers: Shot[] = [
  helperForm("spook_calibration", (name) => ({
    name: name("examples.calibration"),
    entity_id: "sensor.living_room_thermometer",
    offset: -1.5,
    factor: 1,
  })),
  helperForm("spook_time_in_state", (name) => ({
    name: name("examples.time_in_state"),
    entity_id: "binary_sensor.front_door",
    states: ["off"],
  })),
];

/** The row of the blueprint update among the updates on the Settings page. */
function blueprintUpdateRow(page: Page, language: string): Locator {
  return page
    .locator("ha-config-updates")
    .locator("ha-list-item-button")
    .filter({ hasText: names(language).name("blueprints.door_light.name") })
    .first();
}

// The rest: things Spook adds to pages of Home Assistant, and pages the
// guides walk through.
const more: Shot[] = [
  {
    // Where a blueprint update shows up: at the top of Settings, with the
    // other updates.
    name: "blueprint-update-row",
    path: "/config/dashboard",
    async prepare(page, language) {
      await blueprintUpdateRow(page, language).waitFor();
    },
    target: (page) =>
      page
        .locator("ha-card.dashboard-alert-card")
        .filter({ has: page.locator("ha-config-updates") }),
    padding: 16,
    viewport: { width: 1000, height: 800 },
  },
  {
    // The update of a blueprint, opened: where it came from, what changed.
    name: "blueprint-update-dialog",
    path: "/config/dashboard",
    async prepare(page, language) {
      await blueprintUpdateRow(page, language).click();
      const dialog = page.locator("ha-more-info-dialog");
      await dialog.getByRole("dialog").waitFor();
      // The notes arrive after the dialog opens.
      await dialog.locator("ha-markdown").first().waitFor();
      await page.waitForTimeout(1500);
    },
    target: (page) => page.locator("ha-more-info-dialog").getByRole("dialog"),
    cutout: true,
    viewport: { width: 1000, height: 1600 },
  },
  {
    // The menu of Spook's entry, on its integration page: the row called
    // Your homie.
    name: "spook-entry-menu",
    path: "/config/integrations/integration/spook",
    async prepare(page) {
      const entry = page
        .locator("ha-config-entry-row")
        .filter({ hasText: /Your homie/ })
        .first();
      await entry.waitFor();
      // The first menu is the entry's own; the devices under it have theirs.
      const menu = entry.locator("ha-dropdown").first();
      await menu.locator("ha-icon-button[slot=trigger]").click();
      await menu.locator("ha-dropdown-item").last().waitFor();
      await page.waitForTimeout(500);
    },
    // The row, and its menu down to the last item.
    target: (page) => {
      const entry = page
        .locator("ha-config-entry-row")
        .filter({ hasText: /Your homie/ })
        .first();
      const items = entry
        .locator("ha-dropdown")
        .first()
        .locator("ha-dropdown-item");
      return [
        entry.locator("ha-row-item").first(),
        items.first(),
        items.last(),
      ];
    },
    padding: 8,
    // High enough for the whole menu: where the buttons at the top of the
    // page need a second line, it starts lower, and scrolls in a lower one.
    viewport: { width: 1000, height: 900 },
  },
  {
    // The menu of an integration entry, with Disable ringed: how to turn
    // an integration off by hand. The family calendar, the one entry of
    // its integration.
    name: "integration-entry-disable",
    path: "/config/integrations/integration/local_calendar",
    async prepare(page) {
      const entry = page.locator("ha-config-entry-row").first();
      await entry.waitFor();
      const menu = entry.locator("ha-dropdown").first();
      await menu.locator("ha-icon-button[slot=trigger]").click();
      const disable = menu.locator("ha-dropdown-item[value=disable]");
      await disable.waitFor();
      await highlight(disable);
      await page.waitForTimeout(500);
    },
    // The row, and its menu down to the last item.
    target: (page) => {
      const entry = page.locator("ha-config-entry-row").first();
      const items = entry
        .locator("ha-dropdown")
        .first()
        .locator("ha-dropdown-item");
      return [
        entry.locator("ha-row-item").first(),
        items.first(),
        items.last(),
      ];
    },
    padding: 8,
    viewport: { width: 1000, height: 800 },
  },
  {
    // The repairs list down to Movie night, the one the guides start with,
    // ringed.
    name: "repairs-list-movie-night",
    path: "/config/repairs",
    async prepare(page, language) {
      const row = movieNightRepair(page, language);
      await highlight(row);
      // Marked, so `until` finds it again without knowing the language.
      await row.evaluate((element) => element.setAttribute("data-shot", ""));
    },
    target: (page) =>
      page.locator("ha-config-repairs-dashboard").locator("ha-card").first(),
    until: (page) => page.locator("[data-shot]"),
    cutout: true,
    // Tall enough for Movie night, a dozen repairs down.
    viewport: { width: 1000, height: 1800 },
  },
  {
    // Movie night in the editor: the lamps it turns off are gone, and show
    // as their bare IDs.
    name: "automation-movie-night",
    path: "/config/automation/edit/1732000000002",
    target: (page) => page.locator("manual-automation-editor"),
    padding: 0,
    viewport: { width: 760, height: 800 },
  },
  {
    // The settings of an entity, with the Enabled switch ringed: the way by
    // hand in the guide to disable an entity.
    name: "entity-settings-enabled",
    path: "/config/entities",
    async prepare(page) {
      const dialog = await openEntity(page, "sensor.basement_humidity");
      const settings = await localize(
        page,
        "ui.dialogs.more_info_control.settings",
      );
      await dialog.getByRole("button", { name: settings, exact: true }).click();
      const enabled = dialog
        .locator("ha-list-item-switch")
        .filter({
          hasText: await localize(
            page,
            "ui.dialogs.entity_registry.editor.enabled_label",
          ),
        })
        .first();
      await enabled.waitFor();
      await highlight(enabled);
      // The row has no padding of its own: give the ring room around the text.
      await enabled.evaluate((element) => {
        element.style.outlineOffset = "8px";
      });
      await page.waitForTimeout(800);
    },
    target: (page) => page.locator("ha-more-info-dialog").getByRole("dialog"),
    cutout: true,
    viewport: { width: 1000, height: 1200 },
  },
  {
    // A time in state sensor at work, with what it remembers.
    name: "time-in-state-sensor",
    path: "/config/entities",
    async prepare(page) {
      const dialog = await openEntity(page, "sensor.front_door_closed_since");
      const attributes = dialog.locator("ha-attributes ha-expansion-panel");
      if (await attributes.count()) {
        await attributes.first().click();
      }
      await page.waitForTimeout(800);
    },
    target: (page) => page.locator("ha-more-info-dialog").getByRole("dialog"),
    cutout: true,
    viewport: { width: 1000, height: 1200 },
  },
  {
    // The entities nothing provides anymore, the garage sensors left
    // behind: filtered on Not provided, all selected, and the menu with
    // Delete selected open. The steps of the guide, in one picture.
    name: "entities-not-provided",
    path: "/config/entities",
    async prepare(page) {
      const label = (key: string) =>
        localize(page, `ui.panel.config.entities.picker.${key}`);

      await page
        .getByRole("button", {
          name: await localize(
            page,
            "ui.components.subpage-data-table.filters",
          ),
        })
        .first()
        .click();
      const states = page.locator("ha-filter-states");
      await states.locator("ha-expansion-panel").click();
      // Enabled is ticked by default, and would keep every other entity in.
      // Exact: in plenty of languages, it is part of the word for disabled.
      await states
        .getByRole("option", {
          name: await label("status.enabled"),
          exact: true,
        })
        .click();
      await states
        .getByRole("option", {
          name: await label("status.not_provided"),
          exact: true,
        })
        .click();
      // Ticking scrolled the pane: back to the top of the statuses.
      await states.evaluate((element) => element.scrollIntoView());

      await page
        .getByRole("button", {
          name: await localize(
            page,
            "ui.components.subpage-data-table.enter_selection_mode",
          ),
        })
        .click();
      // The box in the header selects every row.
      await page.locator("ha-data-table ha-checkbox").first().click();

      const menu = page.locator("ha-dropdown[slot=selection-bar]").last();
      await menu.locator("[slot=trigger]").click();
      await highlight(menu.locator("ha-dropdown-item[value=delete_selected]"));
      await page.waitForTimeout(500);
    },
    viewport: { width: 1280, height: 900 },
  },
  {
    // An entity nothing provides anymore, opened: what Home Assistant says
    // about it, word for word what people search for.
    name: "entity-not-provided",
    path: "/config/entities",
    async prepare(page) {
      const dialog = await openEntity(
        page,
        "binary_sensor.garage_door_contact",
      );
      await dialog.locator("ha-alert").first().waitFor();
    },
    target: (page) => page.locator("ha-more-info-dialog").getByRole("dialog"),
    // The message and the state under it. Its history is empty: nothing
    // has provided it since Home Assistant started.
    until: (page) =>
      page.locator("ha-more-info-dialog state-card-content").first(),
    cutout: true,
    viewport: { width: 1000, height: 1000 },
  },
];

/** The repair about Movie night in the list. */
function movieNightRepair(page: Page, language: string): Locator {
  return page
    .locator("ha-config-repairs-dashboard")
    .locator("ha-list-item-button")
    .filter({
      hasText: repairTitle(
        language,
        "automation_unknown_entity_references",
        names(language).name("automation.movie_night.name"),
      ),
    })
    .first();
}

/** The AI agents page of Spook's panel, once it has the answer of Spook. */
async function agentsPage(page: Page) {
  const panel = spookPanel(page);
  await panel.locator("[data-summary]").waitFor();
  await panel.locator("[data-instructions]").waitFor();
  // Every shot starts from a home where agents may do more than look.
  await expect(panel.locator("[data-look-only]")).toHaveAttribute(
    "aria-checked",
    "false",
  );
}

/** Opens one group of the AI agents page, so its tools show. */
async function openAgentGroup(page: Page, group: string) {
  const section = spookPanel(page).locator(`[data-agent-group="${group}"]`);
  await section.locator("[data-toggle]").click();
  await section.locator("[data-tools]").waitFor();
}

/** The look only switch, until Spook says it is where it was asked. */
async function switchLookOnly(page: Page, on: boolean) {
  const lookOnly = spookPanel(page).locator("[data-look-only]");
  if ((await lookOnly.getAttribute("aria-checked")) !== String(on)) {
    await lookOnly.click();
  }
  await expect(lookOnly).toHaveAttribute("aria-checked", String(on));
  await expect(lookOnly).toBeEnabled();
}

/**
 * Put text in a code editor of Home Assistant, the way typing it would:
 * one change of the whole text, so the page and Spook see a draft. Nothing
 * is saved.
 */
async function typeInEditor(editor: Locator, text: string) {
  await editor.waitFor();
  await editor.evaluate((element: any, text) => {
    const view = element.codemirror;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
    });
  }, text);
}

/** Move the mouse onto a piece of text in a code editor, to hover it. */
async function hoverInEditor(page: Page, editor: Locator, text: string) {
  const point = await editor.evaluate((element: any, text) => {
    const view = element.codemirror;
    // A few characters in, so the mouse is on the word and not at its edge.
    const at = view.state.doc.toString().indexOf(text) + 2;
    const coords = view.coordsAtPos(at);
    return { x: coords.left, y: (coords.top + coords.bottom) / 2 };
  }, text);
  await page.mouse.move(point.x, point.y);
}

/** The automation editor, switched to YAML. */
async function automationInYaml(page: Page): Promise<Locator> {
  const editor = page.locator("ha-automation-editor");
  await editor
    .getByRole("button", { name: await localize(page, "ui.common.menu") })
    .first()
    .click();
  await page
    .getByText(
      await localize(page, "ui.panel.config.automation.editor.edit_yaml"),
      { exact: true },
    )
    .first()
    .click();
  const yaml = editor.locator("ha-code-editor");
  await yaml.waitFor();
  return yaml;
}

/**
 * The automation that turns on the hallway light at sunset, as a draft in
 * YAML: with two conditions, one that passes right now and one that does
 * not, a color and an icon. The living room thermometer is the one entity
 * whose name says more than its ID in every language.
 */
function sunsetDraft(language: string): string {
  const { name } = names(language);
  return [
    `alias: ${JSON.stringify(name("automation.hallway_light_at_sunset.name"))}`,
    `description: ${JSON.stringify(name("automation.hallway_light_at_sunset.description"))}`,
    "triggers:",
    "  - trigger: sun",
    "    event: sunset",
    "conditions:",
    "  - condition: numeric_state",
    "    entity_id: sensor.living_room_thermometer",
    "    below: 25",
    "  - condition: state",
    "    entity_id: input_boolean.guest_mode",
    '    state: "on"',
    "actions:",
    "  - action: light.turn_on",
    "    target:",
    "      entity_id: light.hallway_light",
    "    data:",
    "      rgb_color: [255, 147, 41]",
    "  - action: homeassistant.set_entity_icon",
    "    data:",
    "      entity_id: light.hallway_light",
    "      icon: mdi:weather-night",
    "",
  ].join("\n");
}

/** The draft above, in the YAML of the automation editor, all drawn. */
async function sunsetInYaml(page: Page, language: string): Promise<Locator> {
  const editor = await automationInYaml(page);
  await typeInEditor(editor, sunsetDraft(language));
  await editor.locator(".spook-inlay-hint").first().waitFor();
  await editor.locator(".spook-preview-icon").first().waitFor();
  await editor.locator(".spook-preview-color").first().waitFor();
  await expect(editor.locator(".spook-live-condition")).toHaveCount(2);
  return editor;
}

const codeEditor: Shot[] = [
  {
    // An automation in YAML, with what Spook adds to it: a name after an
    // ID, a check and a cross on the conditions, a color and an icon.
    name: "editor-automation",
    path: "/config/automation/edit/1732000000001",
    prepare: async (page, language) => {
      await sunsetInYaml(page, language);
    },
    target: (page) => page.locator("ha-automation-editor ha-code-editor"),
    until: (page) =>
      page.locator("ha-automation-editor ha-code-editor .cm-line").last(),
    padding: 0,
    viewport: { width: 760, height: 620 },
  },
  {
    // The hover on an entity ID: where X-ray finds it used, and that Ctrl
    // select opens it.
    name: "editor-hover",
    path: "/config/automation/edit/1732000000001",
    prepare: async (page, language) => {
      const editor = await sunsetInYaml(page, language);
      await hoverInEditor(page, editor, "light.hallway_light");
      await page.locator(".cm-tooltip-hover").first().waitFor();
      await page.waitForTimeout(1000);
    },
    target: (page) => page.locator("ha-automation-editor ha-code-editor"),
    until: (page) =>
      page.locator("ha-automation-editor ha-code-editor .cm-line").last(),
    padding: 0,
    viewport: { width: 760, height: 620 },
    hovers: true,
  },
  {
    // A template with a state that is written wrong, and the Replace
    // button on it. Under it, `states.` with a name after the ID.
    name: "editor-template-check",
    path: "/developer-tools/template",
    prepare: async (page) => {
      const editor = page.locator("ha-code-editor").first();
      await typeInEditor(
        editor,
        [
          "{% if is_state('light.hallway_light', 'On') %}",
          "  {{ states.sensor.living_room_thermometer.state }} °C",
          "{% endif %}",
        ].join("\n"),
      );
      await editor.locator(".spook-inlay-hint").first().waitFor();
      await editor.locator(".cm-lintRange").nth(1).waitFor();
      await hoverInEditor(page, editor, "'On'");
      await page.locator(".cm-tooltip-hover").first().waitFor();
      await page.waitForTimeout(1000);
    },
    // The card of the editor, as the tooltip sticks out above it.
    target: (page) => [
      page.locator("ha-card", { has: page.locator("ha-code-editor") }).first(),
      page.locator(".cm-tooltip-hover").first(),
    ],
    padding: 16,
    viewport: { width: 760, height: 900 },
    hovers: true,
  },
  {
    // The YAML of a dashboard, with icons and colors before their names,
    // and the color picker behind the swatch of one of them.
    name: "editor-color-picker",
    path: "/lovelace/0?edit=1",
    prepare: async (page, language) => {
      const { name } = names(language);
      await page
        .locator("hui-root")
        .getByRole("button", { name: await localize(page, "ui.common.menu") })
        .first()
        .click();
      await page
        .getByText(
          await localize(page, "ui.panel.lovelace.editor.menu.raw_editor"),
          { exact: true },
        )
        .first()
        .click();
      const editor = page.locator("hui-editor ha-code-editor");
      await typeInEditor(
        editor,
        [
          `title: ${JSON.stringify(name("dashboard.title"))}`,
          "views:",
          `  - title: ${JSON.stringify(name("dashboard.title"))}`,
          "    path: home",
          "    type: sections",
          "    sections:",
          "      - type: grid",
          "        cards:",
          "          - type: heading",
          `            heading: ${JSON.stringify(name("dashboard.upstairs"))}`,
          "            icon: mdi:stairs-up",
          "          - type: tile",
          "            entity: light.hallway_light",
          "            icon: mdi:ceiling-light",
          "            color: amber",
          "          - type: tile",
          "            entity: light.bedroom_lamp",
          "            icon: mdi:lamp",
          '            color: "#7e57c2"',
          "",
        ].join("\n"),
      );
      await expect(editor.locator(".spook-preview-icon")).toHaveCount(3);
      await editor
        .getByRole("button", {
          // Not translated yet shows in English, like a repair's title.
          name:
            spook(language).config_panel?.code_editor?.color_picker?.label ??
            spook("en").config_panel.code_editor.color_picker.label,
        })
        .first()
        .click();
      await page.locator("ha-color-picker").first().waitFor();
      await page.waitForTimeout(1000);
    },
    target: (page) => page.locator("hui-editor ha-code-editor"),
    until: (page) => page.locator("hui-editor ha-code-editor .cm-line").last(),
    padding: 0,
    viewport: { width: 760, height: 560 },
  },
  {
    // The Code editor section of Spook's Settings page: the switch, the
    // theme and mode of the editor, and the preview.
    name: "panel-settings-code-editor",
    path: "/spook/settings?section=code_editor",
    viewport: { width: 1000, height: 1100 },
    prepare: async (page) => {
      const panel = spookPanel(page);
      const preview = panel.locator(
        "[data-code-editor-preview] ha-code-editor",
      );
      await preview.locator(".spook-inlay-hint").first().waitFor();
      await preview.locator(".spook-preview-color").first().waitFor();
    },
    target: (page) => spookPanel(page).locator('[data-section="code_editor"]'),
    until: (page) => spookPanel(page).locator("[data-code-editor-preview]"),
    padding: 16,
  },
];

const shots: Shot[] = [
  ...actions,
  ...triggers,
  ...conditions,
  ...helpers,
  ...more,
  ...searches,
  ...repairs,
  ...codeEditor,
  {
    // Installing: Spook's page in the Marketplace, with its Install button.
    name: "marketplace-spook",
    path: "/marketplace",
    async prepare(page, language) {
      await agreeToTheMarketplace(page);
      await openAgain(page, MARKETPLACE_SPOOK);
      await page.locator("ha-card").nth(2).waitFor();
    },
    target: (page) => [
      page.locator("ha-card").nth(0),
      page.locator("ha-card").nth(1),
      page.locator("ha-card").nth(2),
    ],
    padding: 16,
    viewport: { width: 960, height: 900 },
  },
  {
    // The living room TV the home found and nobody set up, under
    // Discovered, with its Ignore button ringed.
    name: "integrations-discovered-ignore",
    path: "/config/integrations/dashboard",
    async prepare(page) {
      const card = page.locator("ha-config-flow-card").first();
      await card.waitFor();
      const ignore = card.getByRole("button", {
        name: await localize(
          page,
          "ui.panel.config.integrations.ignore.ignore",
        ),
        exact: true,
      });
      await ignore.waitFor();
      // The icon of the TV comes from its brand folder, after the card.
      await card
        .locator("img")
        .first()
        .evaluate(
          (image: HTMLImageElement) =>
            image.complete ||
            new Promise((resolve) => {
              image.onload = resolve;
              image.onerror = resolve;
            }),
        );
      await highlight(ignore);
      await page.waitForTimeout(500);
    },
    target: (page) => page.locator("ha-config-flow-card").first(),
    padding: 16,
    viewport: { width: 1000, height: 800 },
  },
  {
    // The Browser tab card on the Settings page of Spook's panel, with a
    // title and an uploaded icon.
    name: "panel-settings-browser-tab",
    path: "/spook/settings",
    prepare: async (page, language) => {
      const card = spookPanel(page).locator("[data-browser-tab]");
      await expect(card.locator("input").first()).toHaveValue(
        names(language).name("examples.browser_tab"),
      );
      await card
        .locator("img")
        .evaluate((image: HTMLImageElement) => image.decode());
      // The last card on the page, below the fold of the window.
      await card.scrollIntoViewIfNeeded();
    },
    target: (page) => spookPanel(page).locator("[data-browser-tab]"),
    padding: 0,
  },
  {
    // The VS Code card on the Settings page of Spook's panel: where VS Code
    // may connect from, as it is until somebody picks another.
    name: "panel-settings-vscode",
    path: "/spook/settings",
    prepare: async (page) => {
      const card = spookPanel(page).locator("[data-vscode]");
      await expect(card.locator("[data-choice-note]")).toBeVisible();
      await card.scrollIntoViewIfNeeded();
    },
    target: (page) => spookPanel(page).locator("[data-vscode]"),
    padding: 0,
  },
  {
    // AI agents in Spook's panel, as the page opens: every group closed.
    name: "panel-agents",
    path: "/spook/settings/agents",
    takesTurns: true,
    prepare: agentsPage,
    // The page under the tabs, from its first line down to the
    // instructions.
    target: (page) => spookPanel(page).locator("main"),
    padding: 0,
    viewport: { width: 1000, height: 1700 },
  },
  {
    // One group opened: what agents can do with energy, each with what it
    // does to the home and a switch of its own.
    name: "panel-agents-group",
    path: "/spook/settings/agents",
    takesTurns: true,
    async prepare(page) {
      await agentsPage(page);
      await openAgentGroup(page, "energy");
    },
    target: (page) => spookPanel(page).locator('[data-agent-group="energy"]'),
    padding: 16,
    viewport: { width: 1000, height: 1700 },
  },
  {
    // Agents may only look: what would change something stays, dimmed,
    // with its own switch where it was.
    name: "panel-agents-look-only",
    path: "/spook/settings/agents",
    takesTurns: true,
    async prepare(page) {
      await agentsPage(page);
      await switchLookOnly(page, true);
      await openAgentGroup(page, "energy");
    },
    restore: (page) => switchLookOnly(page, false),
    target: (page) => [
      spookPanel(page).locator("[data-summary]"),
      spookPanel(page).locator('[data-agent-group="energy"]'),
    ],
    padding: 16,
    viewport: { width: 1000, height: 1700 },
  },
  {
    // The devices Spook adds, as their pages show them.
    name: "device-home-assistant",
    path: () => `/config/devices/device/${readState().devices.homeassistant}`,
    target: devicePage,
    padding: 0,
  },
  {
    name: "device-cloud",
    path: () => `/config/devices/device/${readState().devices.cloud}`,
    target: devicePage,
    padding: 0,
  },
  {
    name: "device-repairs",
    path: () => `/config/devices/device/${readState().devices.repairs}`,
    target: devicePage,
    padding: 0,
  },
  {
    // Inverse, the first step: what to invert.
    name: "helper-inverse-menu",
    path: "/config/helpers",
    prepare: (page, language) => startInverse(page, language),
    target: flowDialog,
    cutout: true,
  },
  {
    // Inverse, a switch: the form to fill in.
    name: "helper-inverse-switch",
    path: "/config/helpers",
    async prepare(page, language) {
      await startInverse(page, language);
      const options = helperTranslations("spook_inverse", language).config.step
        .user.menu_options;
      await page.getByText(options.switch, { exact: true }).click();
      await page.locator("dialog-data-entry-flow ha-form").waitFor();
      await page.waitForTimeout(500);
    },
    target: flowDialog,
    cutout: true,
  },
  {
    // Only the list, readable at the size of a picture on a page.
    name: "repairs-list",
    path: "/config/repairs",
    target: (page) =>
      page.locator("ha-config-repairs-dashboard").locator("ha-card").first(),
    // Six is plenty to make the point, and the rest fades out.
    until: (page) =>
      page
        .locator("ha-config-repairs-dashboard")
        .locator("ha-card")
        .first()
        .getByRole("button")
        .nth(5),
    cutout: true,
  },
  {
    // Spook's trigger and condition in an automation, next to a core action.
    name: "automation-editor",
    path: "/config/automation/edit/1732000000003",
    target: (page) => page.locator("manual-automation-editor"),
    padding: 0,
    viewport: { width: 760, height: 800 },
  },
  {
    name: "automation-cron",
    path: "/config/automation/edit/1732000000003",
    async prepare(page, language) {
      await page
        .locator("manual-automation-editor")
        .getByText(spook(language).triggers.cron.name, { exact: true })
        .click();
      await page.locator("ha-automation-sidebar").waitFor();
    },
    // The automation and the trigger opened next to it, down to its field.
    target: (page) => [
      page.locator("manual-automation-editor"),
      page.locator("ha-automation-sidebar"),
    ],
    until: (page) =>
      page
        .locator("ha-automation-sidebar")
        .locator("ha-textfield, ha-input")
        .first(),
    padding: 0,
  },
  {
    // Everything Spook adds to automations: search for its ghost.
    name: "actions-ghost-search",
    path: "/config/automation/edit/new",
    async prepare(page) {
      await searchForTheGhost(
        page,
        "ui.panel.config.automation.editor.actions.add",
      );
      await page
        .locator("ha-automation-add-search ha-list-item-button")
        .nth(5)
        .waitFor();
    },
    target: (page) =>
      page.locator("add-automation-element-dialog").getByRole("dialog"),
    until: (page) =>
      page.locator("ha-automation-add-search ha-list-item-button").nth(5),
    cutout: true,
  },
  {
    // The same for helpers: Spook's own, all at once.
    name: "helpers-ghost-search",
    path: "/config/helpers",
    async prepare(page) {
      await searchForTheGhost(
        page,
        "ui.panel.config.helpers.picker.create_helper",
      );
      await spookOptions(page).nth(2).waitFor();
    },
    // The page has more dialogs, hidden ones: this is the helper dialog.
    target: (page) => page.locator("dialog-helper-detail").getByRole("dialog"),
    until: (page) => spookOptions(page).last(),
    cutout: true,
  },
  {
    // Your home, counted: the diagnostic sensors of Spook's Home Assistant
    // device.
    name: "home-assistant-numbers",
    path: () => `/config/devices/device/${readState().devices.homeassistant}`,
    // The diagnostic sensors come last, in a card of their own.
    target: (page) =>
      page.locator("ha-device-entities-card").last().locator("ha-card"),
    until: (page) =>
      page
        .locator("ha-device-entities-card")
        .last()
        .locator("state-badge")
        .nth(6),
    cutout: true,
  },
  {
    name: "spook-integration",
    path: "/config/integrations/integration/spook",
  },
  {
    // Step by step what the guide says: add an action, search for snooze.
    name: "action-snooze",
    path: "/config/automation/edit/new",
    async prepare(page, language) {
      const addAction = await localize(
        page,
        "ui.panel.config.automation.editor.actions.add",
      );
      await page
        .locator("manual-automation-editor")
        .getByRole("button", { name: addAction, exact: true })
        .click();

      const dialog = page.locator("add-automation-element-dialog");
      const snooze = spook(language).services.automation_snooze.name;
      await dialog.locator("ha-input-search input").fill(snooze);

      const result = dialog
        .locator("ha-automation-add-search ha-list-item-button")
        .filter({ hasText: snooze })
        .first();
      await result.waitFor();
      await highlight(result);
    },
    target: (page) =>
      page.locator("add-automation-element-dialog").getByRole("dialog"),
    until: (page) =>
      page
        .locator("add-automation-element-dialog")
        .locator("ha-automation-add-search ha-list-item-button")
        .first(),
    cutout: true,
  },
  {
    // The Spook theme, on a dashboard and in the automation editor.
    name: "theme-spook-dashboard",
    path: "/lovelace/0",
    theme: "Spook 👻",
  },
  {
    name: "theme-spook-automations",
    path: "/config/automation/dashboard",
    theme: "Spook 👻",
  },
  {
    // The high contrast themes, in both looks.
    name: "theme-spook-high-contrast-dashboard",
    path: "/lovelace/0",
    theme: "Spook High Contrast 👻",
  },
  {
    name: "theme-home-assistant-high-contrast-dashboard",
    path: "/lovelace/0",
    theme: "Home Assistant High Contrast 👻",
  },
  {
    // The colour blind themes, in both looks.
    name: "theme-spook-colour-blind-red-green-dashboard",
    path: "/lovelace/0",
    theme: "Spook Colour Blind Red-Green 👻",
  },
  {
    name: "theme-home-assistant-colour-blind-red-green-dashboard",
    path: "/lovelace/0",
    theme: "Home Assistant Colour Blind Red-Green 👻",
  },
  {
    name: "theme-spook-colour-blind-blue-yellow-dashboard",
    path: "/lovelace/0",
    theme: "Spook Colour Blind Blue-Yellow 👻",
  },
  {
    name: "theme-home-assistant-colour-blind-blue-yellow-dashboard",
    path: "/lovelace/0",
    theme: "Home Assistant Colour Blind Blue-Yellow 👻",
  },
  {
    // The dimmed themes: dark mode only differs, so the dark shot is the
    // one that shows them.
    name: "theme-spook-dimmed-dashboard",
    path: "/lovelace/0",
    theme: "Spook Dimmed 👻",
  },
  {
    name: "theme-home-assistant-dimmed-dashboard",
    path: "/lovelace/0",
    theme: "Home Assistant Dimmed 👻",
  },
  {
    // The midnight themes: dark mode only differs, so the dark shot is the
    // one that shows them.
    name: "theme-spook-midnight-dashboard",
    path: "/lovelace/0",
    theme: "Spook Midnight 👻",
  },
  {
    name: "theme-home-assistant-midnight-dashboard",
    path: "/lovelace/0",
    theme: "Home Assistant Midnight 👻",
  },
  {
    // The classics.
    name: "theme-solarized-dashboard",
    path: "/lovelace/0",
    theme: "Solarized 👻",
  },
  {
    name: "theme-gruvbox-dashboard",
    path: "/lovelace/0",
    theme: "Gruvbox 👻",
  },
  {
    name: "theme-nord-dashboard",
    path: "/lovelace/0",
    theme: "Nord 👻",
  },
  {
    name: "theme-tokyo-night-dashboard",
    path: "/lovelace/0",
    theme: "Tokyo Night 👻",
  },
  {
    name: "theme-shades-of-purple-dashboard",
    path: "/lovelace/0",
    theme: "Shades of Purple 👻",
  },
  {
    name: "theme-kanagawa-dashboard",
    path: "/lovelace/0",
    theme: "Kanagawa 👻",
  },
  {
    name: "theme-everforest-dashboard",
    path: "/lovelace/0",
    theme: "Everforest 👻",
  },
  {
    name: "theme-ayu-dashboard",
    path: "/lovelace/0",
    theme: "Ayu 👻",
  },
  {
    name: "theme-night-owl-dashboard",
    path: "/lovelace/0",
    theme: "Night Owl 👻",
  },
  {
    name: "theme-dracula-dashboard",
    path: "/lovelace/0",
    theme: "Dracula 👻",
  },
  {
    name: "theme-rose-pine-dashboard",
    path: "/lovelace/0",
    theme: "Rosé Pine 👻",
  },
  {
    name: "theme-one-dark-dashboard",
    path: "/lovelace/0",
    theme: "One Dark 👻",
  },
  {
    // The neon themes.
    name: "theme-synthwave-dashboard",
    path: "/lovelace/0",
    theme: "Synthwave 👻",
  },
  {
    name: "theme-cyberpunk-dashboard",
    path: "/lovelace/0",
    theme: "Cyberpunk 👻",
  },
  {
    // The retro themes.
    name: "theme-phosphor-dashboard",
    path: "/lovelace/0",
    theme: "Phosphor 👻",
  },
  {
    name: "theme-blueprint-dashboard",
    path: "/lovelace/0",
    theme: "Blueprint 👻",
  },
  {
    // The calm themes.
    name: "theme-paper-dashboard",
    path: "/lovelace/0",
    theme: "Paper 👻",
  },
  {
    name: "theme-soft-dashboard",
    path: "/lovelace/0",
    theme: "Soft 👻",
  },
  {
    // The seasonal themes.
    name: "theme-halloween-dashboard",
    path: "/lovelace/0",
    theme: "Halloween 👻",
  },
  {
    name: "theme-christmas-dashboard",
    path: "/lovelace/0",
    theme: "Christmas 👻",
  },
  {
    name: "theme-new-years-eve-dashboard",
    path: "/lovelace/0",
    theme: "New Year's Eve 👻",
  },
  {
    name: "theme-easter-dashboard",
    path: "/lovelace/0",
    theme: "Easter 👻",
  },
  {
    name: "theme-kings-day-dashboard",
    path: "/lovelace/0",
    theme: "King's Day 👻",
  },
  {
    name: "theme-diwali-dashboard",
    path: "/lovelace/0",
    theme: "Diwali 👻",
  },
  {
    name: "theme-lunar-new-year-dashboard",
    path: "/lovelace/0",
    theme: "Lunar New Year 👻",
  },
  {
    name: "theme-ramadan-and-eid-dashboard",
    path: "/lovelace/0",
    theme: "Ramadan and Eid 👻",
  },
  {
    name: "theme-hanukkah-dashboard",
    path: "/lovelace/0",
    theme: "Hanukkah 👻",
  },
  {
    name: "theme-valentines-day-dashboard",
    path: "/lovelace/0",
    theme: "Valentine's Day 👻",
  },
  {
    name: "theme-wedding-dashboard",
    path: "/lovelace/0",
    theme: "Wedding 👻",
  },
  {
    name: "theme-pride-dashboard",
    path: "/lovelace/0",
    theme: "Pride 👻",
  },
  {
    name: "theme-birthday-dashboard",
    path: "/lovelace/0",
    theme: "Birthday 👻",
  },
];

// Every theme in the template editor too: its page shows the colours it
// gives code, next to the dashboard. The editor opens on Home Assistant's
// own example template, with a bit of everything in it.
shots.push(
  ...shots
    .filter((shot) => shot.theme && shot.name.endsWith("-dashboard"))
    .map((shot) => ({
      name: shot.name.replace(/-dashboard$/, "-template"),
      path: "/developer-tools/template",
      theme: shot.theme,
    })),
);

takeShots(shots, () => readState().tokens);
