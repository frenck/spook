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

// Use Home Assistant directly so a cached draft cannot pass the save check.
export async function dashboard(url, token, create = false) {
  const socket = new WebSocket(url.replace("http:", "ws:") + "/api/websocket");
  const signal = AbortSignal.timeout(10000);
  const receive = async () =>
    JSON.parse((await once(socket, "message", { signal }))[0]);
  let id = 0;
  async function command(type, data = {}) {
    socket.send(
      JSON.stringify({ id: ++id, type, url_path: "browser-test", ...data }),
    );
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
      await command("lovelace/dashboards/create", { title: "Browser smoke" });
      await command("lovelace/config/save", {
        config: dashboardConfig("Original", "night", "/closed-test/"),
      });
    }
    return (await command("lovelace/config", { force: true })).views[0].title;
  } finally {
    socket.close();
  }
}
