// From vscode/ with a packaged dist/spook.vsix and SPOOK_CODE_SERVER_ROOT set:
// node test/activation/studio/mcp.mjs
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { WebSocketServer } from "ws";
import { install } from "./install.mjs";
import { server } from "./server.mjs";

// Simulate the connected home's availability snapshots. There is no MCP
// implementation here and no sign-in, approval or tool execution.
async function fixture(version) {
  const token = randomBytes(32).toString("hex");
  const ha = "2026.12.1";
  let requests = 0;
  const http = createServer((_, response) => {
    requests++;
    response.writeHead(404).end();
  });
  const sockets = new WebSocketServer({ server: http, path: "/api/websocket" });
  sockets.on("connection", (socket) => {
    const send = (frame) => socket.send(JSON.stringify(frame));
    let authenticated = false;
    socket.on("message", (data) => {
      const { id, type, access_token } = JSON.parse(data.toString());
      if (!authenticated) {
        if (type !== "auth" || access_token !== token) return socket.close();
        authenticated = true;
        return send({ type: "auth_ok", ha_version: ha });
      }
      const success = (result) =>
        send({ type: "result", id, success: true, result });
      switch (type) {
        case "spook/editor/compatibility":
          return success({
            version,
            protocol_min: 1,
            protocol_max: 1,
            protocol: 1,
            homeassistant_min: ha,
            capabilities: ["automation.open"],
            reason: null,
          });
        case "get_config":
          return success({
            location_name: "Test Home",
            version: ha,
            components: ["spook", "mcp_server"],
          });
        case "auth/current_user":
          return success({ id: "a".repeat(32), is_admin: true, name: "Test" });
        case "config_entries/subscribe":
          success(null);
          return send({
            id,
            type: "event",
            event: [
              {
                type: "added",
                entry: { domain: "mcp_server", state: "loaded" },
              },
            ],
          });
        default:
          send({
            type: "result",
            id,
            success: false,
            error: {
              code: "unknown_command",
              message: "Unsupported test request",
            },
          });
      }
    });
    send({ type: "auth_required", ha_version: ha });
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  return {
    token,
    url: "http://127.0.0.1:" + http.address().port,
    async close() {
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
      http.closeAllConnections();
      await new Promise((done) => http.close(done));
      assert.equal(requests, 0, "Discovery must not contact the MCP endpoint");
    },
  };
}

async function checkStatus(page, expected) {
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: "Test Home" })
    .first()
    .waitFor();
  const picker = page.locator(".quick-input-widget");
  await page.keyboard.press("F1");
  await picker.locator("input").first().fill(">Spook: Copilot and MCP");
  await picker
    .locator(".monaco-list-row:visible")
    .filter({ hasText: "Copilot and MCP" })
    .first()
    .click();
  const message = await page
    .locator(".notification-list-item-message:visible")
    .filter({ hasText: "Test Home · " })
    .first()
    .innerText();
  if (message.includes("could not register an MCP server provider"))
    throw new Error(
      "This Studio host lacks MCP provider support. Use a code-server build exposing the VS Code MCP API.",
    );
  assert.ok(message.includes(expected), message);
  console.log(message);
}

if (!process.env.SPOOK_CODE_SERVER_ROOT)
  throw new Error(
    "Set SPOOK_CODE_SERVER_ROOT to the unpacked code-server directory.",
  );
const directory = resolve(process.env.SPOOK_CODE_SERVER_ROOT);
const root = mkdtempSync(join(tmpdir(), "spook-mcp-"));
const profile = join(root, "profile");
const extensions = join(root, "extensions");
let browser, home;
try {
  mkdirSync(join(profile, "User"), { recursive: true });
  const installed = install(
    join(directory, "bin/code-server"),
    profile,
    extensions,
    "dist/spook.vsix",
  );
  home = await fixture(installed);
  // browserUrl is machine scoped. Remote extension hosts read Machine
  // settings while local hosts read the profile's User settings.
  mkdirSync(join(profile, "Machine"), { recursive: true });
  writeFileSync(
    join(profile, "Machine/settings.json"),
    JSON.stringify({ "spook.studio.browserUrl": home.url }),
  );
  writeFileSync(
    join(profile, "User/settings.json"),
    JSON.stringify({
      "workbench.startupEditor": "none",
      "extensions.autoUpdate": false,
      "chat.mcp.autostart": "never",
      "spook.mcp.enabled": true,
      "spook.studio.browserUrl": home.url,
    }),
  );
  browser = await chromium.launch();
  // Start fresh extension hosts so both decisions include startup discovery.
  for (const [path, expected] of [
    [
      "mcp/spook",
      "This workspace already defines the Home Assistant MCP server.",
    ],
    ["mcp-other", "Spook offered the Home Assistant server to VS Code."],
  ]) {
    const folder = join(root, path.replace("/", "-"));
    mkdirSync(join(folder, ".vscode"), { recursive: true });
    writeFileSync(
      join(folder, "configuration.yaml"),
      "homeassistant:\n  name: Test Home\n",
    );
    writeFileSync(
      join(folder, ".vscode/mcp.json"),
      JSON.stringify({
        servers: { manual: { type: "http", url: home.url + "/api/" + path } },
      }),
    );
    await server({
      directory,
      root,
      profile,
      extensions,
      folder,
      browser,
      home,
      installed,
      integration: installed,
      check: (page) => checkStatus(page, expected),
    });
  }
} finally {
  try {
    await browser?.close();
  } finally {
    try {
      await home?.close();
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  }
}
