import {
  type Fact,
  whyAnswer,
  whyNotAnswer,
} from "../../../src/editor/why/facts.ts";
import { type Labels, speaker } from "../../../src/editor/why/speaker.ts";
import type { Row, Story } from "../../../src/editor/why/story.ts";
import { whyNotStory } from "../../../src/editor/why/why-not-story.ts";
import { whyStory } from "../../../src/editor/why/why-story.ts";

// What a home answers, in the shape it goes over the connection.
export const askedAt = "2026-12-20T23:40:00+01:00";
export const home = { timeZone: "Europe/Amsterdam" };

export const at = (time: string) => `2026-12-20T${time}+01:00`;

const entities = {
  "light.hallway": { name: "Hallway light", state: "on" },
  "light.downstairs": { name: "Downstairs", state: "on" },
  "sensor.lux": { name: "Hallway lux", state: "34", unit: "lx" },
  "binary_sensor.motion": {
    name: "Hallway motion",
    state: "on",
    device_class: "motion",
  },
  "automation.lighting": { name: "Hallway lighting", state: "on" },
  "script.evening": { name: "Evening", state: "off" },
};

export function whyFacts(chain: Fact[], end?: Fact, more: Fact = {}) {
  return {
    entity_id: chain[0]?.entity_id ?? "light.hallway",
    asked_at: askedAt,
    keep_days: 10,
    left_out: false,
    limits: [],
    entities,
    chain,
    end,
    ...more,
  };
}

export function whyNotFacts(findings: Fact[], more: Fact = {}) {
  return {
    entity_id: "automation.lighting",
    asked_at: askedAt,
    keep_days: 10,
    left_out: false,
    limits: [],
    entities,
    item_id: "187",
    mode: "single",
    window: { start: "2026-12-19T23:40:00+01:00", end: askedAt },
    findings,
    ...more,
  };
}

// Home Assistant itself calls motion that is on "Detected".
export const labels: Labels = ({ deviceClass, state }, fallback) =>
  deviceClass === "motion"
    ? state === "on"
      ? "Detected"
      : "Clear"
    : state === "on"
      ? "On"
      : state === "off"
        ? "Off"
        : fallback;

export const now = Date.parse(askedAt);

export function tellWhy(facts: ReturnType<typeof whyFacts>, zone = home) {
  const answer = whyAnswer(facts, String(facts.entity_id));
  return whyStory(answer, speaker(zone, answer.entities, labels, now));
}

export function tellWhyNot(facts: ReturnType<typeof whyNotFacts>) {
  const answer = whyNotAnswer(facts, String(facts.entity_id));
  return whyNotStory(answer, speaker(home, answer.entities, labels, now));
}

const words = (pieces: Row["text"]) =>
  pieces
    .map((piece) => (typeof piece === "string" ? piece : piece.name))
    .join("")
    // The space before AM and PM differs per version of its data.
    .replace(/\s/g, " ");

function lines(rows: Row[], indent = ""): string[] {
  return rows.flatMap((row) => [
    indent + [row.text, ...(row.more ?? [])].map(words).join(" "),
    ...lines(row.rows ?? [], indent + "  "),
  ]);
}

export const read = ({ heading, rows, notes }: Story) => ({
  heading: words([heading]),
  rows: lines(rows),
  notes: notes.map((note) => words([note])),
});

export const changed: Fact = {
  step: "state_change",
  when: at("23:14:05"),
  entity_id: "light.hallway",
  from: "off",
  to: "on",
  rests_on: ["live_state", "recorder_state"],
};
export const ran: Fact = {
  step: "automation",
  when: at("23:14:04"),
  entity_id: "automation.lighting",
  item_id: "187",
  run_id: "run",
  action: "light.turn_on",
  at_step: "action/0",
  trigger: {
    path: "trigger/0",
    platform: "state",
    entity_id: "binary_sensor.motion",
  },
  rests_on: ["recorder_event", "trace"],
};
export const motion: Fact = {
  step: "state_change",
  when: at("23:14:03"),
  entity_id: "binary_sensor.motion",
  from: "off",
  to: "on",
  rests_on: ["recorder_state"],
};
export const device: Fact = {
  kind: "device",
  entity_id: "binary_sensor.motion",
  has_device: true,
  rests_on: ["recorder_state"],
};
