import { once } from "node:events";

import WebSocket from "ws";

function dashboardConfig(title, path, navigation_path) {
  return {
    views: [
      {
        title,
        path,
        cards: [
          {
            type: "button",
            tap_action: { action: "navigate", navigation_path },
          },
        ],
      },
    ],
  };
}

export function browserDashboard(
  title = "Original",
  name = "Kitchen",
  icon = "mdi:door",
) {
  const config = dashboardConfig(title, "night", "/closed-test/");
  Object.assign(config.views[0].cards[0], { name, icon });
  config.views[0].cards.push({ type: "markdown", content: "Keep this card" });
  config.views[0].cards.push({
    type: "tile",
    entity: "input_number.hallway_lux",
    state_content: "step",
  });
  config.views.push({
    title: "Garden",
    path: "garden",
    cards: [
      { type: "markdown", content: "Keep this view" },
      {
        type: "custom:solar-arc-card",
        display: { show_labels: false, arc_width: 8 },
      },
    ],
  });
  return config;
}

// A local custom element stands in for a third-party dashboard resource.
// Only Home Assistant creates the element and supplies its saved options.
export async function checkCustomCard(page, home) {
  await page.evaluate(() => {
    customElements.define(
      "solar-arc-card",
      class extends HTMLElement {
        setConfig({ display }) {
          if (
            typeof display.arc_width !== "number" ||
            typeof display.show_labels !== "boolean"
          )
            throw new Error("Missing custom card display options");
          this.textContent = `Arc width ${display.arc_width} · Labels ${display.show_labels ? "on" : "off"}`;
        }
      },
    );
    history.pushState(null, "", "/browser-test/garden");
    window.dispatchEvent(new Event("location-changed"));
  });
  await page.waitForURL(home.url + "/browser-test/garden");
  await page
    .locator("hui-markdown-card")
    .filter({ hasText: "Keep this view" })
    .first()
    .waitFor();
  await page
    .locator("solar-arc-card")
    .filter({ hasText: "Arc width 8 · Labels off" })
    .first()
    .waitFor();
}

export async function withSocket(url, token, run) {
  const socket = new WebSocket(url.replace("http:", "ws:") + "/api/websocket");
  const receive = async () =>
    JSON.parse(
      (
        await once(socket, "message", { signal: AbortSignal.timeout(10000) })
      )[0],
    );
  let id = 0;
  async function command(type, data = {}) {
    socket.send(JSON.stringify({ id: ++id, type, ...data }));
    const response = await receive();
    if (response.id !== id || !response.success)
      throw new Error("Home Assistant rejected " + type);
    return response.result;
  }
  try {
    if ((await receive()).type !== "auth_required")
      throw new Error("Expected Home Assistant authentication");
    socket.send(JSON.stringify({ type: "auth", access_token: token }));
    if ((await receive()).type !== "auth_ok")
      throw new Error("Dashboard setup failed to authenticate");
    return await run(command);
  } finally {
    socket.close();
  }
}

export async function withDashboardTypes({ url, token }, check) {
  await withSocket(url, token, async (command) => {
    const ids = [];
    async function create(url_path, title) {
      const item = await command("lovelace/dashboards/create", {
        url_path,
        title,
      });
      ids.push(item.id);
    }
    try {
      await create("strategy-test", "Picker strategy");
      await command("lovelace/config/save", {
        url_path: "strategy-test",
        config: { strategy: { type: "original-states" } },
      });
      // Without a saved configuration Home Assistant generates the dashboard.
      await create("empty-test", "Picker empty");
      await check();
    } finally {
      for (const dashboard_id of ids)
        await command("lovelace/dashboards/delete", { dashboard_id });
    }
  });
}

// A second Home Assistant client edits the sibling card while VS Code is dirty.
export async function withSiblingEdit({ url, token }, original, check) {
  const edited = structuredClone(original);
  edited.views[0].cards[1].content = "Remote sibling";
  const save = (config) =>
    withSocket(url, token, (command) =>
      command("lovelace/config/save", { url_path: "browser-test", config }),
    );
  await save(edited);
  try {
    await check(edited);
  } finally {
    await save(original);
  }
}

// Use Home Assistant directly so a cached draft cannot pass the save check.
export async function dashboard(url, token, create = false) {
  return withSocket(url, token, async (command) => {
    const url_path = "browser-test";
    if (create) {
      await command("lovelace/dashboards/create", {
        url_path: "closed-test",
        title: "Unopened",
      });
      await command("lovelace/config/save", {
        url_path: "closed-test",
        config: dashboardConfig(
          "Kitchen",
          "kitchen",
          "/browser-test/night?query=ok",
        ),
      });
      await command("lovelace/dashboards/create", {
        url_path,
        title: "Browser smoke",
      });
      await command("lovelace/config/save", {
        url_path,
        config: browserDashboard(),
      });
    }
    return command("lovelace/config", { url_path, force: true });
  });
}
