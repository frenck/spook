import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Serve only the packaged extension and disposable files. Never mount the
// checkout or the user's configuration in the browser.
const root = mkdtempSync(join(tmpdir(), "spook-web-"));
try {
  const tests = join(root, "tests");
  const folder = join(root, "home");
  mkdirSync(tests);
  mkdirSync(folder);
  mkdirSync(join(folder, "packages"));
  mkdirSync(join(folder, "blueprints/template/homeassistant"), {
    recursive: true,
  });
  writeFileSync(
    join(
      folder,
      "blueprints/template/homeassistant/inverted_binary_sensor.yaml",
    ),
    `blueprint:
  name: Invert a binary sensor
  domain: template
  input:
    reference_entity:
      name: Binary sensor to be inverted
      selector:
        entity:
          domain: binary_sensor
variables:
  reference_entity: !input reference_entity
`,
  );
  writeFileSync(
    join(folder, "packages/door.yaml"),
    `template:
  - triggers:
      - trigger: state
        entity_id: binary_sensor.front_door
    variables:
      room: Kitchen
    actions:
      - action: light.turn_on
        target:
          entity_id: light.hall
    sensor:
      - name: Door
        state: "{{ room }} {{ trigger.to_state.state }}"
`,
  );
  writeFileSync(
    join(folder, "packages/cleanup.yaml"),
    `automation:
  - alias: Hallway
    triggers:
      - platform: state # keep
        entity_id: light.hall
      - trigger: device
        domain: light
        device_id: abcdef0123456789abcdef0123456789
        entity_id: light.hall
        type: turned_on
    actions: []
`,
  );
  writeFileSync(
    join(folder, "packages/hallway.yaml"),
    `template:
  - use_blueprint:
      path: homeassistant/inverted_binary_sensor.yaml
      input:
        reference_entity: binary_sensor.front_door
`,
  );
  writeFileSync(
    join(folder, "scripts.yaml"),
    `welcome:
  alias:   Welcome
  variables:
    base: &defaults
      brightness: 128
    copy: *defaults
    custom:
      <<: *defaults
      transition: 2
  sequence: []
`,
  );
  writeFileSync(
    join(tests, "package.json"),
    JSON.stringify({
      name: "spook-test",
      publisher: "local",
      version: "0.0.1",
      engines: { vscode: "^1.100.0" },
    }),
  );
  copyFileSync(new URL("./run.cjs", import.meta.url), join(tests, "run.cjs"));
  writeFileSync(
    join(folder, "configuration.yaml"),
    "homeassistant:\n  name: !secret home_name\n  packages: !include_dir_named packages\nautomation: !include automations.yaml\nscript: !include scripts.yaml\ntemplate porch: !include porch.yaml\nfrontend:\n  themes:\n    Test:\n      modes:\n        dark:\n          ha-color-primary-50: '#ABC8'\n          primary-color: rgba(10,  20, 30, .35) # keep\n    AuroraMist:\n      primary-color: '#305070'\nlovelace:\n  dashboards:\n    test-dashboard:\n      mode: yaml\n      filename: dashboard.yaml\n",
  );
  writeFileSync(
    join(folder, "porch.yaml"),
    `- trigger:
    - platform: state # keep
      entity_id: light.porch
  action:
    - service: light.turn_on
      target: {entity_id: light.hall}
  sensor:
    - name: Porch
      state: "{{ trigger.id }}"
      attributes:
        action: preserve
        platform: preserve
`,
  );
  writeFileSync(
    join(folder, "dashboard.yaml"),
    `views:
  - title: Main
    theme: AuroraMist
    cards:
      - type: tile
        entity: light.test
        hide_stat: true # keep
        visibility:
          - condition: state
            entity: light.hall
            state: 'on'
          - condition: and
            conditions:
              - condition: time
                weekdays:
                  - tue
                  - fri
              - condition: numeric_stat # keep
                entity: sensor.hall_temperature
                above: 18
        tap_action:
          action: toggle
      - type: tile
        entity: light.porch
        hide_state: true
      - type: energy-date-selection
        collection_key: energy_house
      - type: energy-usage-graph
        collection_key: energy_h
        show_legend: true
      - type: calendar
        entities: [calendar.family]
        initial_view: dayGridMonth
      - type: picture-glance
        entities: [light.porch]
        image_entity: image.porch
      - type: custom:solar-arc-card
        cards:
          - type: button
            tap_action:
              action: navigat
  - title: Other
    cards: []
`,
  );
  writeFileSync(
    join(folder, "automations.yaml"),
    `- alias:   Test
  triggers:
    - trigger: state
      entity_id: light.desk
  actions:
    - stop: "{{ trigger.to_state.state }}"
    - stop: "{{ states('light.test') | lower is defined }}"
  # File comments survive
`,
  );
  writeFileSync(
    join(folder, "ordinary.yaml"),
    `name:   "{{ states('light.test') }}"\n`,
  );
  execFileSync("unzip", ["-q", "dist/spook.vsix", "extension/*", "-d", root]);
  const yaml = process.env.SPOOK_TEST_YAML_EXTENSION;
  const result = spawnSync(
    "vscode-test-web",
    [
      "--testRunnerDataDir",
      resolve("node_modules/.cache/vscode-test-web"),
      "--quality",
      "stable",
      "--host",
      "localhost",
      "--port",
      "19397",
      "--browser",
      "chromium",
      "--headless",
      "--extensionDevelopmentPath",
      tests,
      "--extensionTestsPath",
      join(tests, "run.cjs"),
      "--extensionPath",
      join(root, "extension"),
      ...(yaml ? ["--extensionPath", resolve(yaml)] : []),
      folder,
    ],
    {
      encoding: "utf8",
      timeout: 120000,
      killSignal: "SIGKILL",
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  if (result.error) throw result.error;
  const output = result.stdout + "\n" + result.stderr;
  if (result.status !== 0) {
    console.error(output);
    throw new Error("VS Code web host failed");
  }
  for (const marker of [
    "Spook web host checks passed",
    ...(yaml ? ["Red Hat YAML coexistence passed"] : []),
  ]) {
    const line = output.split("\n").find((line) => line.includes(marker));
    if (!line) throw new Error("Missing test result: " + marker);
    console.log(line);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
