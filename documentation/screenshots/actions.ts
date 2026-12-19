/**
 * The shots of Spook's actions, as the Actions tool of Home Assistant shows
 * them once they are filled in.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import type { Name } from "./builders";
import { openAgain } from "./frontend";
import { names } from "./names";
import type { Page } from "@playwright/test";
import type { Shot } from "./shot";

const here = dirname(fileURLToPath(import.meta.url));

/** Spook's actions, with the fields they take. */
function services(): Record<string, any> {
  const file = join(
    here,
    "..",
    "..",
    "custom_components",
    "spook",
    "services.yaml",
  );
  return parse(readFileSync(file, "utf-8"));
}

/**
 * What an action is filled in with. Values only known once Home Assistant
 * runs are looked up in the browser: `{ deviceOf: "sun" }` is the device of
 * the integration entry of a domain, `{ entry: "radio_browser" }` the entry
 * itself. By domain, not by name: a name can change with the language. A
 * user has nothing but a name: `{ user: name("user.babysitter") }`. An
 * entity that gets its ID from the name of the home goes by its domain too:
 * `{ entityOf: "weather" }`. And `{ assistant: "preferred" }` is the voice
 * assistant Home Assistant starts out with.
 */
interface Fill {
  target?: object;
  data?: Record<string, unknown>;
}

/**
 * One of Spook's actions in the Actions tool, picked and filled in, the way
 * "Try this action" on the website opens it. Named after the action, like
 * `action-homeassistant-create-area`. Anything typed in that people read
 * comes from seed/names: hand a function that takes `name` for those.
 */
export function action(
  service: string,
  filled: Fill | ((name: Name) => Fill) = {},
  // A window of another size, for a form too long for the usual one.
  viewport = { width: 1000, height: 1800 },
): Shot {
  return {
    name: `action-${service.replace(/[._]/g, "-")}`,
    path: "/config/tools/action",
    async prepare(page, language) {
      const fill = asLists(
        service,
        typeof filled === "function" ? filled(names(language).name) : filled,
      );

      // The tool remembers the last action in the browser, so the action
      // goes there, and the page opens again to pick it up.
      await page.evaluate(
        async ({ service, fill }) => {
          const hass = (document.querySelector("home-assistant") as any).hass;
          const [domain, name] = service.split(".");
          if (!hass.services[domain]?.[name]) {
            throw new Error(`This home has no ${service}`);
          }

          const entries: any[] = await hass.callWS({
            type: "config_entries/get",
          });
          const users: any[] = await hass.callWS({ type: "config/auth/list" });
          const { preferred_pipeline: preferredPipeline } = await hass.callWS({
            type: "assist_pipeline/pipeline/list",
          });
          const resolve = (value: any): any => {
            if (Array.isArray(value)) {
              return value.map(resolve);
            }
            if (value && typeof value === "object") {
              if ("deviceOf" in value) {
                const entry = entries.find(
                  (entry) => entry.domain === value.deviceOf,
                );
                return (Object.values(hass.devices) as any[]).find((device) =>
                  device.config_entries.includes(entry?.entry_id),
                )?.id;
              }
              if ("entry" in value) {
                return entries.find((entry) => entry.domain === value.entry)
                  ?.entry_id;
              }
              if ("entityOf" in value) {
                return Object.keys(hass.states).find((entityId) =>
                  entityId.startsWith(`${value.entityOf}.`),
                );
              }
              if ("assistant" in value) {
                return preferredPipeline;
              }
              if ("user" in value) {
                return users.find((user) => user.name === value.user)?.id;
              }
              return Object.fromEntries(
                Object.entries(value).map(([key, inner]) => [
                  key,
                  resolve(inner),
                ]),
              );
            }
            return value;
          };
          localStorage.setItem(
            "panel-dev-action-state-service-data",
            JSON.stringify({
              action: service,
              target: resolve(fill.target ?? {}),
              data: resolve(fill.data ?? {}),
            }),
          );
          localStorage.setItem("panel-dev-action-state-yaml-mode", "false");
        },
        { service, fill },
      );
      await openAgain(page, "/config/tools/action");
      // The first card is the action's own. An action with a condition in
      // it has cards of its own inside.
      await page.locator("tools-action ha-card").first().waitFor();

      // A field for one label draws before Home Assistant handed it the
      // labels, calls the one in it an unknown item, and never looks again.
      const labels = page.locator("tools-action ha-selector-label");
      if (await labels.count()) {
        await page.waitForTimeout(1_000);
        await labels.locator("ha-label-picker").evaluateAll((pickers: any[]) =>
          Promise.all(
            pickers.map(async (picker) => {
              const { value } = picker;
              picker.value = undefined;
              await picker.updateComplete;
              picker.value = value;
            }),
          ),
        );
      }
    },
    target: (page) => page.locator("tools-action ha-card").first(),
    cutout: true,
    // Tall enough for most forms, narrow enough to read on the site.
    viewport,
  };
}

/**
 * A field that takes several values shows nothing for a single one, so
 * those get a list, the way the field itself would hand it over.
 */
function asLists(service: string, fill: Fill): Fill {
  // An action Spook adds to another integration has the name of that in front
  // in services.yaml. His own do not.
  const entry = service.replace(/^spook\./, "").replace(".", "_");
  const fields = services()[entry]?.fields ?? {};
  const data = Object.fromEntries(
    Object.entries(fill.data ?? {}).map(([key, value]) => {
      // The form leaves out what it does not know, and nobody would notice.
      if (!fields[key]) {
        throw new Error(`${service} has no field ${key}`);
      }
      const selector = Object.values(fields[key]?.selector ?? {})[0] as any;
      return [
        key,
        selector?.multiple && !Array.isArray(value) ? [value] : value,
      ];
    }),
  );
  return { ...fill, data };
}

/**
 * One of Spook's actions that answers, performed, with its response under
 * it. `before` makes something for the action to answer about, and
 * `restore` puts the home back after. Named like `action()` names it.
 */
export function actionWithResponse(
  service: string,
  filled: Fill | ((name: Name) => Fill),
  before: (page: Page) => Promise<void>,
  restore?: (page: Page) => Promise<void>,
): Shot {
  const shot = action(service, filled);

  return {
    ...shot,
    // What `before` changes shows in other pictures, like the lamps.
    takesTurns: true,
    async prepare(page, language) {
      await shot.prepare!(page, language);
      await relabelChoices(page);

      const tool = page.locator("tools-action");
      const perform = tool
        .locator("ha-card")
        .first()
        .locator("ha-progress-button");
      const response = tool.locator("ha-card").nth(1);

      // The recorder only answers about the time it has been running, and
      // the home may have started a moment ago. Asked again until it knows.
      for (let attempt = 0; ; attempt++) {
        await perform.click();
        try {
          await response.waitFor({ timeout: 5_000 });
          break;
        } catch (error) {
          if (attempt >= 5) {
            throw error;
          }
          await page.waitForTimeout(30_000);
        }
      }

      // Now it knows, something to answer about, and the question again.
      await before(page);
      await perform.click();
      await response.locator("ha-yaml-editor").waitFor();

      // The button shows a check for a moment before it is a button again.
      await page.waitForTimeout(3_000);
    },
    restore: restore && ((page) => restore(page)),
    // The action, and what it answered under it.
    target: (page) => [
      page.locator("tools-action ha-card").first(),
      page.locator("tools-action ha-card").nth(1),
    ],
    // Close around the cards, so nothing of the tabs above comes in.
    padding: 12,
    cutout: false,
  };
}

/**
 * The buttons of a field with a choice of selectors are named once, when
 * the field first draws, and that can be before the names of Spook's
 * choices are loaded: they then stay empty. A Home Assistant frontend
 * matter. Handing each field its choices again names them.
 */
export async function relabelChoices(
  page: Page,
  within = "tools-action",
): Promise<void> {
  await page
    .locator(`${within} ha-selector-choose`)
    .evaluateAll(async (fields: any[]) => {
      for (const field of fields) {
        const { choose } = field.selector;
        field.selector = {
          ...field.selector,
          choose: { ...choose, choices: { ...choose.choices } },
        };
        await field.updateComplete;
      }
    });
}
