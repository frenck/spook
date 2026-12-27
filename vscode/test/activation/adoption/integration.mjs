import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// A disposable integration unknown to the extension. Keep the domain loaded
// when pulse disappears so the editor has to notice an individual action change.
export function installIntegration(config) {
  const component = join(config, "custom_components", "prism");
  mkdirSync(join(component, "translations"), { recursive: true });
  writeFileSync(
    join(component, "manifest.json"),
    JSON.stringify({
      domain: "prism",
      name: "Prism",
      version: "1.0.0",
      integration_type: "service",
      iot_class: "calculated",
      requirements: [],
    }),
  );
  writeFileSync(
    join(component, "__init__.py"),
    `import probatio

from homeassistant.core import callback
from homeassistant.helpers import config_validation as cv

DOMAIN = "prism"
CONFIG_SCHEMA = cv.empty_config_schema(DOMAIN)


async def async_setup(hass, config):
    @callback
    def pulse(call):
        pass

    @callback
    def remove(call):
        if hass.services.has_service(DOMAIN, "pulse"):
            hass.services.async_remove(DOMAIN, "pulse")

    hass.services.async_register(
        DOMAIN, "pulse", pulse,
        schema=probatio.Schema({probatio.Required("pattern"): probatio.In(["ripples", "waves"])}),
    )
    hass.services.async_register(DOMAIN, "remove", remove, schema=probatio.Schema({}))
    return True
`,
  );
  writeFileSync(
    join(component, "services.yaml"),
    `pulse:
  fields:
    pattern:
      required: true
      selector:
        select:
          options:
            - ripples
            - waves
remove: {}
`,
  );
  writeFileSync(
    join(component, "translations", "en.json"),
    JSON.stringify({
      title: "Prism",
      services: {
        pulse: {
          name: "Prism pulse",
          description: "Simulate a pulse with the selected pattern.",
          fields: {
            pattern: {
              name: "Pattern",
              description: "Choose the pulse pattern.",
            },
          },
        },
        remove: {
          name: "Remove pulse",
          description: "Unregister the Prism pulse action.",
        },
      },
    }),
  );
  appendFileSync(join(config, "configuration.yaml"), "\nprism:\n");
}
