import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function writeFixtures(folder) {
  mkdirSync(join(folder, "packages"), { recursive: true });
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
}
