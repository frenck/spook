import assert from "node:assert/strict";

import type { BlueprintKind } from "../../../../src/editor/blueprints/catalog.ts";
import { makeBlueprint } from "../../../../src/editor/blueprints/make/blueprint.ts";
import {
  canBeInput,
  type Candidate,
  candidatesIn,
} from "../../../../src/editor/blueprints/make/candidates.ts";
import {
  type Details,
  suggestedInputs,
  takenNames,
} from "../../../../src/editor/blueprints/make/inputs.ts";
import {
  doesTheSame,
  filledIn,
} from "../../../../src/editor/blueprints/make/proof.ts";
import { sourceOf } from "../../../../src/editor/blueprints/make/source.ts";

type Choice = {
  kind?: BlueprintKind;
  inFile?: boolean;
  home?: Details;
  tick?: (candidate: Candidate) => boolean;
};

export function readSource(
  text: string,
  { kind = "automation", inFile }: Choice = {},
) {
  const source = sourceOf(kind, text, inFile);
  assert.ok(!("problem" in source), JSON.stringify(source));
  return source;
}

// A blueprint of a text, with everything ticked unless told otherwise.
export function make(text: string, choice: Choice = {}) {
  const { home, tick = () => true } = choice;
  const source = readSource(text, choice);
  const candidates = candidatesIn(source, home);
  const chosen = candidates.filter(canBeInput).filter(tick);
  const inputs = suggestedInputs(chosen, takenNames(source), home);
  const { description } = source.config;
  const about = {
    name: "Hall",
    ...(typeof description === "string" && { description: description.trim() }),
  };
  const made = makeBlueprint(source, about, inputs, home);
  assert.ok(made);

  // Whatever a test is about, it always has to do the same.
  const filled = filledIn(source, made);
  assert.ok(filled && doesTheSame(source, made, filled), made.text);

  const lines = made.text.split("\n");
  return {
    source,
    candidates,
    inputs,
    made,
    text: made.text,
    // What comes after the part about the blueprint itself.
    body: lines
      .slice(lines.findIndex((line, i) => i > 0 && /^[^ ]/.test(line)))
      .join("\n"),
    left: made.left.map(({ line, why }) => [lines[line - 1].trim(), why]),
  };
}

export const emptyHome: Details = {
  has: () => false,
  name: () => undefined,
  deviceClass: () => undefined,
  unit: () => undefined,
  integration: () => undefined,
  entityKind: () => undefined,
};
