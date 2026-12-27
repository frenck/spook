import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { dashboard, withSocket } from "./dashboard.mjs";
import { onboard } from "./onboard.mjs";

export async function availablePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function configure(root, port, integration) {
  const config = join(root, "home");
  mkdirSync(join(config, ".storage"), { recursive: true });
  // Skip optional onboarding services that reach out to external providers.
  writeFileSync(
    join(config, ".storage/onboarding"),
    JSON.stringify({
      version: 4,
      minor_version: 1,
      key: "onboarding",
      data: { done: ["core_config", "analytics", "integration"] },
    }),
  );
  writeFileSync(
    join(config, "configuration.yaml"),
    `homeassistant:
  name: Test Home
  latitude: 0
  longitude: 0
  elevation: 0
  time_zone: UTC
  country: NL
  unit_system: metric
http:
  server_host: 127.0.0.1
  server_port: ${port}
frontend:
system_log:
sun:
automation: !include automations.yaml
script: !include scripts.yaml
recorder:
`,
  );
  writeFileSync(
    join(config, "automations.yaml"),
    `- id: "1234567890123"
  alias: Browser smoke
  description: Original
  triggers:
    - trigger: time_pattern
      minutes: "/15"
  conditions:
    - condition: time
      after: "21:30:00"
      before: "07:30:00"
  actions: []
  mode: single
`,
  );
  writeFileSync(
    join(config, "scripts.yaml"),
    `browser_smoke:
  alias: Browser smoke
  description: Original
  variables:
    related: "{{ integration_entities('spook') }}"
    state: "{{ states('automation.browser_smoke') }}"
  sequence:
    - stop: "{{ states.automation.browser_smoke.state }}"
input_example:
  alias: Input example
  fields:
    dim_level:
      selector:
        number:
          min: 0
          max: 100
    secret_code:
      selector:
        number:
          min: 0
          max: 999999
    note:
      selector:
        text: {}
  sequence:
    - stop: Done
trace_example:
  alias: Trace example
  sequence:
    - if:
        - condition: template
          value_template: "{{ false }}"
      then: []
    - alias: Second condition check
      if:
        - condition: template
          value_template: "{{ false }}"
      then: []
    - variables:
        count: 37
        hallway_score: 918733
  mode: single
`,
  );
  mkdirSync(join(config, "custom_components"));
  execFileSync("unzip", [
    "-q",
    integration,
    "-d",
    join(config, "custom_components/spook"),
  ]);
  return config;
}

function documents(url, token) {
  async function config(
    kind,
    { id, update, method = update ? "POST" : "GET" } = {},
  ) {
    let path;
    if (kind === "Automation")
      path = "/api/config/automation/config/" + (id ?? "1234567890123");
    else if (kind === "Script")
      path = "/api/config/script/config/" + (id ?? "browser_smoke");
    else throw new Error("Unsupported test document");
    const response = await fetch(url + path, {
      signal: AbortSignal.timeout(10000),
      redirect: "error",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      method,
      body: update ? JSON.stringify(update) : undefined,
    });
    if (!response.ok)
      throw new Error("Test document request failed (" + response.status + ")");
    const data = await response.json();
    if (!data || typeof data !== "object" || Array.isArray(data))
      throw new Error("Invalid test document response");
    return data;
  }

  async function write(kind, update, id) {
    const result = await config(kind, { id, update });
    assert.equal(result.result, "ok");
    assert.deepEqual(await config(kind, { id }), update);
  }

  return {
    async automationAlias() {
      return (await config("Automation")).alias;
    },
    async removeAutomation() {
      const result = await config("Automation", { method: "DELETE" });
      if (result.result !== "ok")
        throw new Error("Could not remove test automation");
    },
    async read(kind) {
      if (kind === "Dashboard")
        return (await dashboard(url, token)).views[0].title;
      return (await config(kind)).description;
    },
    async readMode(kind) {
      return (await config(kind)).mode;
    },
    async changeDescription(kind, description) {
      const updated = { ...(await config(kind)), description };
      await write(kind, updated);
    },
    async changeMode(kind, mode) {
      await write(kind, { ...(await config(kind)), mode });
    },
    async withSiblingEdit(kind, id, save) {
      const original = await config(kind, { id });
      const edited = { ...original, description: "Remote sibling" };
      assert.notEqual(original.description, edited.description);
      try {
        await write(kind, edited, id);
        await save();
        assert.deepEqual(await config(kind, { id }), edited);
      } finally {
        await write(kind, original, id);
      }
    },
  };
}

// A home that stops during a test only shows up as a refused connection, and its
// log is gone with the folder. Say what happened while it is still there.
function reportExit(config, reason) {
  console.error("Home Assistant stopped by itself:", reason);
  try {
    const log = readFileSync(join(config, "home-assistant.log"), "utf8");
    console.error(log.split("\n").slice(-30).join("\n"));
  } catch (error) {
    console.error("It left no log:", error.code);
  }
}

export async function assistant(
  root,
  customize,
  integration = "dist/spook.zip",
  remember,
) {
  const port = await availablePort();
  const url = "http://127.0.0.1:" + port;
  const config = configure(root, port, integration);
  customize?.(config);
  mkdirSync(join(config, "www"));
  let child;
  let exited;
  let closing = false;
  async function close() {
    closing = true;
    const running = child;
    if (running?.pid && running.exitCode === null && !running.signalCode) {
      running.kill();
      const timer = setTimeout(() => running.kill("SIGKILL"), 10000);
      await exited;
      clearTimeout(timer);
    }
  }

  async function start(ready) {
    // Check that this process owns the port before sending credentials.
    const marker = randomBytes(16).toString("hex");
    writeFileSync(join(config, "www/test.txt"), marker);
    child = spawn(
      "python",
      [
        "-m",
        "homeassistant",
        "-c",
        config,
        "--ignore-os-check",
        "--skip-pip",
        "--log-no-color",
      ],
      { stdio: "ignore" },
    );
    closing = false;
    exited = once(child, "close").then(
      ([code, signal]) => {
        if (!closing) reportExit(config, signal ?? code);
      },
      () => undefined,
    );
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      if (!child.pid || child.exitCode !== null || child.signalCode) break;
      const response = await fetch(url + "/local/test.txt", {
        redirect: "error",
        signal: AbortSignal.timeout(2000),
      }).catch(() => undefined);
      if (
        response?.ok &&
        (await response.text()) === marker &&
        (!ready || (await ready().catch(() => false)))
      )
        return;
      await delay(250);
    }
    throw new Error(
      "Home Assistant did not start. Check the Python environment and frontend dependencies.",
    );
  }

  try {
    await start();
    const username = "editor";
    const password = randomBytes(24).toString("hex");
    const token = await onboard(url, username, password, remember);
    // Home Assistant tries new HTTP settings for five minutes. Unless somebody
    // confirms them, it restarts itself in the middle of a longer test.
    await withSocket(url, token, (command) => command("http/config/promote"));
    await dashboard(url, token, true);
    const docs = documents(url, token);

    async function restart(replacementZip) {
      await close();
      if (child.exitCode !== 0)
        throw new Error("Test home did not shut down cleanly");
      try {
        if (replacementZip) {
          // Replace only the component in this disposable home. Retain the
          // account, configuration, port and storage across the restart.
          const component = join(config, "custom_components/spook");
          rmSync(component, { recursive: true });
          execFileSync("unzip", ["-q", replacementZip, "-d", component]);
        }
        await start(async () => {
          const response = await fetch(
            url + "/api/config/config_entries/entry?domain=spook",
            {
              redirect: "error",
              signal: AbortSignal.timeout(2000),
              headers: { Authorization: "Bearer " + token },
            },
          );
          if (!response.ok) return false;
          const [spook] = await response.json();
          if (spook?.domain !== "spook" || spook.state !== "loaded")
            return false;
          await docs.read("Automation");
          return true;
        });
      } catch (error) {
        await close();
        throw error;
      }
    }

    return { url, close, restart, username, token, password, ...docs };
  } catch (error) {
    await close();
    throw error;
  }
}
