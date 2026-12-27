import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect } from "playwright/test";

import { openHomeEditor } from "../home-editor.mjs";
import { withSocket } from "../web/home/dashboard.mjs";

// This home has no Supervisor. What Home Assistant would know of one: the user
// it connects as, and that the app of Studio Code Server runs.
export function installStudioApp(config) {
  const component = join(config, "custom_components", "studio_app");
  mkdirSync(component, { recursive: true });
  writeFileSync(
    join(component, "manifest.json"),
    JSON.stringify({
      domain: "studio_app",
      name: "Studio app",
      version: "1.0.0",
      requirements: [],
    }),
  );
  writeFileSync(
    join(component, "__init__.py"),
    `from types import SimpleNamespace

from homeassistant.auth.const import GROUP_ID_ADMIN
from homeassistant.components.hassio.const import DATA_ADDONS_LIST
from homeassistant.components.http.const import DATA_SUPERVISOR_USER
from homeassistant.core import SupportsResponse
from homeassistant.helpers import config_validation as cv

DOMAIN = "studio_app"
CONFIG_SCHEMA = cv.empty_config_schema(DOMAIN)


async def async_setup(hass, config):
    async def start(call):
        user = await hass.auth.async_create_system_user(
            "Supervisor", group_ids=[GROUP_ID_ADMIN]
        )
        hass.data[DATA_SUPERVISOR_USER] = user
        app = {"slug": "a0d7b954_vscode", "state": "started"}
        hass.data[DATA_ADDONS_LIST] = [SimpleNamespace(to_dict=lambda: app)]
        token = await hass.auth.async_create_refresh_token(user)
        return {"token": hass.auth.async_create_access_token(token)}

    hass.services.async_register(
        DOMAIN, "start", start, supports_response=SupportsResponse.ONLY
    )
    return True
`,
  );
  appendFileSync(join(config, "configuration.yaml"), "\nstudio_app:\n");
}

// The same home, for a Studio Code Server that connects as its Supervisor.
export async function asSupervisor(home) {
  const { response } = await withSocket(home.url, home.token, (command) =>
    command("call_service", {
      domain: "studio_app",
      service: "start",
      return_response: true,
    }),
  );
  return { ...home, token: response.token };
}

const tab = (page, name) => page.locator(".tab").filter({ hasText: name });

async function windowCode(page) {
  const code = page
    .locator(".statusbar-item")
    .filter({ hasText: /^\s*[0-9a-f]{12}\s*$/ });
  await code.waitFor({ timeout: 60000 });
  return (await code.textContent()).trim();
}

// `home` is where a person signed in, and not as the Supervisor.
export async function checkHandoff(page, home) {
  async function ticketFor(kind, key) {
    return withSocket(home.url, home.token, (command) =>
      command("spook/editor/handoff", { kind, key }),
    );
  }
  async function send(ticket, session) {
    await withSocket(home.url, home.token, (command) =>
      command("spook/editor/studio_send", { ticket, session }),
    );
  }

  const first = await windowCode(page);
  // The way the person opens another tab: it shares the sign-in of the app.
  const opening = page.waitForEvent("popup");
  await page.evaluate(() => void window.open(location.href));
  const other = await opening;
  const second = await windowCode(other);
  const answer = await ticketFor("script", "trace_example");
  assert.deepEqual(answer.studio, [first, second].sort());

  await send(answer.ticket, second);
  await tab(other, "script.trace_example").waitFor();
  assert.equal(await tab(page, "script.trace_example").count(), 0);
  await other.close();
  console.log("Opened a script in the chosen one of two Studio windows");

  // A person goes from the panel of the app to their automations. That takes
  // the frame away, but the extension keeps running on the server for hours.
  const address = page.url();
  const panel = new URL("/studio-panel", address).href;
  await page.route(panel, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><iframe style="width: 100%; height: 90vh" src="${address}"></iframe>`,
    }),
  );
  await page.goto(panel);
  const studio = page.frameLocator("iframe");
  await windowCode(studio);
  assert.equal(await tab(studio, "browser_smoke").count(), 0);
  await page.locator("iframe").evaluate((frame) => frame.remove());
  await expect
    .poll(async () => (await ticketFor("script", "trace_example")).studio, {
      timeout: 20000,
    })
    .toEqual([]);

  // Without a window, the dialog of Home Assistant links to the app.
  const editor = await openHomeEditor(
    page.context().browser(),
    home,
    "1234567890123",
  );
  try {
    await editor.locator("ha-automation-editor ha-dropdown").first().click();
    await editor.locator('[data-spook="open-in-vscode"]').click();
    const opened = editor.context().waitForEvent("page");
    await editor.getByRole("link", { name: "Studio Code Server" }).click();
    assert.equal(
      new URL((await opened).url()).pathname,
      "/app/a0d7b954_vscode",
    );
    await editor.getByText("if Spook connects within two minutes").waitFor();
  } finally {
    await editor.context().close();
  }

  await page.goto(address);
  await tab(page, "browser_smoke").waitFor({ timeout: 60000 });
  console.log("Opened what waited in the Studio window that connected later");
}
