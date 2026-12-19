import { appendFileSync } from "node:fs";
import { join } from "node:path";

function simulatedLight(id, name) {
  return `      - name: ${name}
        default_entity_id: light.${id}
        unique_id: studio_${id}
        state: "{{ states('input_number.${id}_output') | int(0) > 0 }}"
        level: "{{ states('input_number.${id}_output') | int(0) }}"
        turn_on:
          - action: input_number.set_value
            target:
              entity_id: input_number.${id}_output
            data:
              value: 255
        turn_off:
          - action: input_number.set_value
            target:
              entity_id: input_number.${id}_output
            data:
              value: 0
        set_level:
          - action: input_number.set_value
            target:
              entity_id: input_number.${id}_output
            data:
              value: "{{ brightness }}"`;
}

// Read back the brightness Home Assistant actually sends to the light (0–255).
export function installHallway(config) {
  appendFileSync(
    join(config, "configuration.yaml"),
    `
input_boolean:
  hallway_motion:
    name: Hallway motion
    initial: false
  sleep_mode:
    name: Sleep mode
    initial: true
input_number:
  hallway_lux:
    name: Hallway illuminance
    min: 0
    max: 1000
    initial: 12
    unit_of_measurement: lx
  hallway_output:
    name: Hallway output
    min: 0
    max: 255
    initial: 0
  movie_room_output:
    name: Movie room output
    min: 0
    max: 255
    initial: 0
template:
  - light:
${simulatedLight("hallway", "Hallway")}
${simulatedLight("movie_room", "Movie room")}
`,
  );
  appendFileSync(
    join(config, "automations.yaml"),
    `
- id: "1234567890124"
  alias: Hallway lighting
  triggers:
    - trigger: state
      entity_id: input_boolean.hallway_motion
      to: "on"
  conditions:
    - condition: numeric_state
      entity_id: input_number.hallway_lux
      below: 20
  actions:
    - action: light.turn_on
      target:
        entity_id: light.hallway
      data:
        brightness_pct: "{{ 100 if is_state('input_boolean.sleep_mode', 'on') else 80 }}"
  mode: single
`,
  );
  appendFileSync(
    join(config, "scripts.yaml"),
    `
movie_night:
  alias: Movie night
  sequence:
    - action: light.turn_on
      target:
        entity_id: light.hallway
      data:
        brightness_pct: 35
`,
  );
}
