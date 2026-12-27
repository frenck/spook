import { readFile } from "node:fs/promises";

import type {
  DryRunQuestion,
  Kind,
} from "../../../src/editor/dry-run/facts.ts";
import { dryRunAnswer } from "../../../src/editor/dry-run/read-answer.ts";
import type { RunAnswer } from "../../../src/editor/dry-run/story.ts";
import { pretendedIn } from "../../../src/editor/dry-run/values.ts";
import type { Entity } from "../../../src/editor/home/entities.ts";
import {
  type Labels,
  type Piece,
  speaker,
} from "../../../src/editor/why/speaker.ts";
import type { Row } from "../../../src/editor/why/story.ts";

export type Raw = Record<string, unknown>;

// Real answers of a home, that tests/dry_run/test_facts_extension.py writes.
export const home = JSON.parse(
  await readFile(new URL("home-answers.json", import.meta.url), "utf8"),
) as {
  reasons: { code: string; facts: Raw }[];
  answers: Record<string, Raw & { kind: Kind }>;
};

export const askedAt = "2026-12-20T21:14:00+01:00";

const entities = {
  "light.hallway": { name: "Hallway light", state: "off" },
  "light.stairs": { name: "Stairs light", state: "on" },
  "sensor.lux": { name: "Hallway light level", state: "12", unit: "lx" },
  "binary_sensor.motion": {
    name: "Hallway motion",
    state: "on",
    device_class: "motion",
  },
};

// A walk in the shape it goes over the connection. What is not told about it is
// what it is most of the time.
export function walk(more: Raw = {}): Raw {
  return {
    steps: [],
    end: { how: "finished" },
    changes: "something",
    unsure: [],
    notes: [],
    doors: [],
    may_reach: [],
    asks_for_trigger: false,
    looked_at: [],
    assumed: { read: [], not_read: [] },
    limits: [],
    ...more,
  };
}

export function rawAnswer(run: Raw = {}, more: Raw = {}): Raw {
  return {
    kind: "automation",
    asked_at: askedAt,
    time_zone: "Europe/Amsterdam",
    entities,
    run: walk(run),
    triggers: [],
    fields: [],
    ...more,
  };
}

export function runAnswer(run: Raw = {}, more: Raw = {}) {
  const raw = rawAnswer(run, more);
  const answer = dryRunAnswer(raw, raw.kind as Kind);
  if (answer.told !== "run") throw new Error(JSON.stringify(answer));
  return answer;
}

export const turnsOn = (path: string, id = "light.hallway"): Raw => ({
  kind: "call_service",
  path,
  call: "light.turn_on",
  data: { value: {} },
  entities: [
    {
      entity_id: id,
      is: "changes",
      changes: [{ what: "state", from: "off", to: "on" }],
    },
  ],
});

export const entityList = [
  { id: "light.hallway", name: "Hallway light", state: "off" },
  { id: "sensor.lux", name: "Hallway light level", state: "12", unit: "lx" },
  { id: "binary_sensor.motion", name: "Hallway motion", state: "on" },
] as unknown as Entity[];

export const known = (answer: RunAnswer, labels?: Labels) => ({
  speak: speaker(answer, new Map(answer.entities), labels, answer.askedAt),
  entities: new Map(entityList.map((entity) => [entity.id, entity])),
  labels,
});

export const pretending = (question: Partial<DryRunQuestion> = {}) =>
  pretendedIn({ kind: "automation", config: {}, ...question });

export const read = (pieces: Piece[]) =>
  pieces
    .map((piece) => (typeof piece === "string" ? piece : piece.name))
    .join("")
    .replace(/\s/g, " ");

// What somebody reads of a row, line by line.
export const lines = (row: Row<unknown>): string[] => [
  read(row.text),
  ...(row.more ?? []).map(read),
  ...(row.rows ?? []).flatMap((inside) =>
    lines(inside).map((line) => "  " + line),
  ),
];
